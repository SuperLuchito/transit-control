"""Prepare the Surgut demonstration SimulationInput from local surgut-source.osm.pbf."""

import argparse
import json
from collections import defaultdict, deque
from datetime import datetime, timedelta, timezone
from itertools import pairwise
from math import hypot
from pathlib import Path

from backend.simulation.engine import ENGINE_V2
from backend.simulation.fleet import surgut_fleet_roads
from data.simulation.osm_roads import extract_buildings
from backend.simulation.geometry import STOP_SNAP_M, Path as SimPath, project, road_index, road_path, vector, vertices

TZ_PLUS_5 = timezone(timedelta(hours=5))
ATTRIBUTION = "© OpenStreetMap contributors, ODbL 1.0 (https://www.openstreetmap.org/copyright)"
CART_REVISION = "surgut-demo-osm-20261128-3"
PLAN_REVISION = "surgut-demo-schedule-2"
SURGUT_DEMO_CAMERA = [73.4005, 61.2523]

# Key OSM references from surgut-source.osm.pbf (2026-11-27T21:21:21Z, seq 4020)
REL_ROUTE_10 = 18579777
SHARED_JAM_CORRIDOR = [
    (259701055, 655142256, 4827033600),
    (490519429, 4827033600, 1216029937),
    (259701054, 1216029937, 1047211262),
    (466056319, 1047211262, 1958701756),
    (243405931, 1958701756, 759933462),
    (490519426, 759933462, 9404651417),
    (1019687263, 9404651417, 2807959938),
    (276173373, 2807959938, 9239453950),
    (1000964584, 9239453950, 302919423),
    (254453782, 302919423, 759933456),
    (254453781, 759933456, 2807959937),
    (276173374, 2807959937, 4827033598),
    (490519423, 4827033598, 302919427),
]

# A -> B -> C bypass detour on Route 10: ДК Строитель (356621194) -> Университет (660546045), bypassing Газпром
BYPASS_GAZPROM_EDGES = [
    (27586881, 356621194, 3803298188),
    (376956483, 3803298188, 660546049),
    (376956482, 660546049, 759904794),
    (139217157, 759904794, 9277939849),
    (1005591081, 9277939849, 1810973138),
    (265903457, 1810973138, 759904709),
    (257264539, 759904709, 302919553),
    (893628128, 302919553, 8305452131),
    (51334020, 8305452131, 1138834926),
    (51334020, 1138834926, 660546045),
]

def _load_osm(pbf_path: Path):
    import osmium as osm

    nodes: dict[int, tuple[list[float], dict[str, str]]] = {}
    ways: dict[int, tuple[list[int], dict[str, str]]] = {}
    rel10_members: list[tuple[str, int, str]] = []
    restrictions: list[tuple[int, dict[str, str], list[tuple[str, int, str]]]] = []

    for obj in osm.FileProcessor(pbf_path):
        typ = obj.type_str()
        if typ == "n":
            nodes[obj.id] = ([obj.location.lon, obj.location.lat], dict(obj.tags))
        elif typ == "w":
            ways[obj.id] = ([n.ref for n in obj.nodes], dict(obj.tags))
        elif typ == "r":
            if obj.id == REL_ROUTE_10:
                rel10_members = [(m.type, m.ref, m.role) for m in obj.members]
            elif obj.tags.get("type") == "restriction":
                restrictions.append((obj.id, dict(obj.tags), [(m.type, m.ref, m.role) for m in obj.members]))
    return nodes, ways, rel10_members, restrictions


def _build_split_graph(ways: dict[int, tuple[list[int], dict[str, str]]]):
    deg = defaultdict(int)
    drivable: dict[int, tuple[list[int], str]] = {}
    for wid, (refs, tags) in ways.items():
        hw = tags.get("highway")
        if hw in {None, "construction", "footway", "path", "cycleway", "steps", "pedestrian", "track"}:
            continue
        if hw == "service" and wid != 1352899735:
            continue
        access = next((tags[k] for k in ("bus", "psv", "motor_vehicle", "vehicle", "access") if k in tags), None)
        if access in {"no", "private"}:
            continue
        implied = "yes" if tags.get("junction") == "roundabout" or hw == "motorway" else "no"
        oneway = tags.get("oneway:bus", tags.get("oneway", implied))
        if oneway not in {"yes", "1", "true", "no", "0", "false", "-1"}:
            continue
        drivable[wid] = (refs, oneway)
        for ref in refs:
            deg[ref] += 1

    adj = defaultdict(list)
    for wid, (refs, oneway) in drivable.items():
        seq = list(refs) if oneway != "-1" else list(reversed(refs))
        fwd_only = oneway in {"yes", "1", "true", "-1"}
        cuts = [0] + [i for i in range(1, len(seq) - 1) if deg[seq[i]] > 1] + [len(seq) - 1]
        for a, b in zip(cuts, cuts[1:]):
            u, v = seq[a], seq[b]
            adj[u].append((wid, u, v))
            if not fwd_only:
                adj[v].append((wid, v, u))
    return adj


def _turn_rules(restrictions):
    rules = defaultdict(list)
    for rel_id, tags, members in restrictions:
        exceptions = {item.strip() for item in tags.get("except", "").split(";")}
        kind = tags.get("restriction:bus") or tags.get("restriction:psv")
        if not kind and exceptions & {"psv", "bus"}:
            continue
        kind = kind or tags.get("restriction:motor_vehicle") or tags.get("restriction")
        if not kind:
            continue
        via = [ref for typ, ref, role in members if typ == "n" and role == "via"]
        if len(via) != 1 or any(typ != "n" and role == "via" for typ, _, role in members):
            raise ValueError(f"Unsupported via for turn restriction {rel_id} in the Surgut extract")
        targets = {ref for typ, ref, role in members if typ == "w" and role == "to"}
        for typ, ref, role in members:
            if typ == "w" and role == "from":
                rules[via[0], ref].append((kind, targets))
    return rules


def _turn_allowed(rules, incoming, outgoing):
    if incoming is None:
        return True
    way, previous, junction = incoming
    target, _, following = outgoing
    only = []
    for kind, targets in rules.get((junction, way), ()):
        matches = target in targets
        if way == target:
            reversing = previous == following
            matches = matches and (reversing if kind.endswith("u_turn") else not reversing)
        if kind.startswith("no_") and matches:
            return False
        if kind.startswith("only_"):
            only.append(matches)
    return not only or any(only)


def _check_turns(edges, rules):
    for before, after in zip(edges, edges[1:]):
        if before[2] != after[1] or not _turn_allowed(rules, before, after):
            raise ValueError(f"Invalid turn at node {before[2]} from way {before[0]} to {after[0]}")


def _bfs(adj, src, dst, *, rules, incoming=None):
    # Each possible arrival at a junction permits a different set of onward turns.
    queue = deque([(src, incoming)])
    parent = {incoming: None}
    while queue:
        node, previous = queue.popleft()
        if node == dst:
            path = []
            while previous != incoming:
                path.append(previous)
                previous = parent[previous]
            return path[::-1]
        for edge in adj[node]:
            if edge not in parent and _turn_allowed(rules, previous, edge):
                parent[edge] = previous
                queue.append((edge[2], edge))
    raise ValueError(f"No permitted bus path from {src} to {dst}")


def _way_edge_coords(ways, nodes, wid: int, u: int, v: int) -> list[list[float]]:
    refs, tags = ways[wid]
    implied = "yes" if tags.get("junction") == "roundabout" or tags.get("highway") == "motorway" else "no"
    oneway = tags.get("oneway:bus", tags.get("oneway", implied))
    seq = list(refs) if oneway != "-1" else list(reversed(refs))
    i, j = seq.index(u), seq.index(v)
    if i <= j:
        sub = seq[i:j + 1]
    elif oneway in {"yes", "1", "true", "-1"} and seq[0] == seq[-1]:
        sub = seq[i:-1] + seq[:j + 1]
    elif oneway in {"yes", "1", "true", "-1"}:
        raise ValueError(f"Way {wid} does not allow bus travel from {u} to {v}")
    else:
        sub = list(reversed(seq[j:i + 1]))
    return vertices([nodes[r][0] for r in sub])


def _walk_rel10_edges(ways, rel10_members) -> list[tuple[int, int, int]]:
    wids = [ref for t, ref, _ in rel10_members if t == "w"]
    edges = []
    # Check first two ways to orient start
    r0 = ways[wids[0]][0]
    r1 = ways[wids[1]][0]
    cur = r0[-1] if r0[-1] in (r1[0], r1[-1]) else r0[0]
    start0 = r0[0] if cur == r0[-1] else r0[-1]
    edges.append((wids[0], start0, cur))
    for wid in wids[1:]:
        refs = ways[wid][0]
        if refs[0] == cur:
            nxt = refs[-1]
        elif refs[-1] == cur:
            nxt = refs[0]
        else:
            raise ValueError(f"Rel 10 discontinuity at way {wid}")
        edges.append((wid, cur, nxt))
        cur = nxt
    return edges


def _split_edge_at_node(edge: tuple[int, int, int], split_node: int, ways) -> list[tuple[int, int, int]]:
    wid, u, v = edge
    refs = ways[wid][0]
    if split_node not in refs or split_node in (u, v):
        return [edge]
    return [(wid, u, split_node), (wid, split_node, v)]


def _schedule_stops(path: SimPath, stops: list[dict], start_dt: datetime, speed_m_s: float = 9.0, dwell_s: int = 10):
    # Allow up to 35 m for an intermediate sidewalk platform when preparing this demo.
    candidates = []
    for idx, stop in enumerate(stops):
        pos = stop["position"]
        if idx == 0:
            candidates.append([(hypot(*vector(path.points[0], pos)), 0.0)])
            continue
        if idx == len(stops) - 1:
            candidates.append([(hypot(*vector(path.points[-1], pos)), path.length)])
            continue
        matches = []
        for si, (a, b) in enumerate(zip(path.points, path.points[1:])):
            frac, err = project(pos, a, b)
            d0, d1 = path.distances[si], path.distances[si + 1]
            dist = d1 if frac == 1 else d0 + frac * (d1 - d0)
            if 0 < dist < path.length and err <= 35.0:
                matches.append((err, dist))
        candidates.append(matches)
    limits = [path.length + 1e-6]
    for idx in range(len(stops) - 1, -1, -1):
        latest = max((d for _, d in candidates[idx] if d < limits[-1]), default=None)
        if latest is None:
            raise ValueError(f"Stop {stop['stop_id']} ({stops[idx]['name']}) out of order")
        limits.append(latest)

    out_stops = []
    placements = []
    prev_d = -1e-6
    cur_dt = start_dt
    for idx, (stop, matches, lim) in enumerate(zip(stops, candidates, reversed(limits[1:]))):
        err, dist = min((e, d) for e, d in matches if prev_d < d <= lim)
        if idx > 0:
            travel_s = max(25, round((dist - prev_d) / speed_m_s) + 12)
            cur_dt = cur_dt + timedelta(seconds=travel_s)
        arr = cur_dt
        dep = arr + timedelta(seconds=dwell_s)
        cur_dt = dep
        prev_d = dist
        out_stops.append({
            "stop_id": stop["stop_id"],
            "name": stop["name"],
            "position": stop["position"],
            "arrival_at": arr.isoformat(),
            "departure_at": dep.isoformat(),
        })
        if err > STOP_SNAP_M:
            snapped, _ = path.at(dist)
            road_id = next(rid for rid, s, e in path.road_spans if s - 1e-3 <= dist <= e + 1e-3)
            placements.append({
                "stop_index": idx,
                "stop_id": stop["stop_id"],
                "road_id": road_id,
                "road_position": [round(v, 8) for v in snapped],
                "offset_m": round(err, 2),
            })
    return out_stops, placements


def build_surgut_demo(pbf_path: Path) -> tuple[dict, dict]:
    nodes, ways, rel10_members, restrictions = _load_osm(pbf_path)
    rules = _turn_rules(restrictions)
    adj = _build_split_graph(ways)

    # 1. Route 10 (18579777): preserve the published road boundaries, including the Gazprom bypass joins.
    r10_raw = _walk_rel10_edges(ways, rel10_members)
    r10_edges: list[tuple[int, int, int]] = []
    for edge in r10_raw:
        if edge[0] == 169308561:
            r10_edges.extend(_split_edge_at_node(edge, 658397321, ways))
        elif edge[0] == 154653642:
            r10_edges.extend(_split_edge_at_node(edge, 356621194, ways))
        elif edge[0] == 51334020:
            r10_edges.extend(_split_edge_at_node(edge, 660546045, ways))
        else:
            r10_edges.append(edge)

    # Split edges matching shared jam corridor endpoints if needed (already split in r10)
    r10_plat_ids = [ref for t, ref, role in rel10_members if t == "n" and role.startswith(("platform", "stop"))]
    r10_stops_raw = [
        {"stop_id": f"osm:node:{nid}", "name": nodes[nid][1].get("name", f"Stop {nid}"), "position": nodes[nid][0]}
        for nid in r10_plat_ids[:14]
    ]

    # 2. Route 2 (Demonstrative Surgut Demo Loop passing WEB camera + shared 30 let Pobedy westbound + opposite eastbound)
    # Reuse Route 10's exact 30 let Pobedy westbound chain from 302919418 -> 655083287 so both routes share all 46 westbound edges.
    r10_idx_start = next(i for i, e in enumerate(r10_edges) if e[1] == 302919418)
    r10_idx_end = next(i for i, e in enumerate(r10_edges) if e[2] == 655083287)
    seg_30let_wb = r10_edges[r10_idx_start:r10_idx_end + 1]
    seg_cam1 = _bfs(adj, 655083287, 773698877, rules=rules, incoming=seg_30let_wb[-1])
    seg_cam2 = _bfs(adj, 773698877, 654043012, rules=rules, incoming=seg_cam1[-1])
    seg_mira = _bfs(adj, 654043012, 302919427, rules=rules, incoming=seg_cam2[-1])
    seg_eb = _bfs(adj, 302919427, 302919418, rules=rules, incoming=seg_mira[-1])
    r2_edges = seg_30let_wb + seg_cam1 + seg_cam2 + seg_mira + seg_eb

    # Verify r10 contains SHARED_JAM_CORRIDOR in exact same direction!
    for jam_edge in SHARED_JAM_CORRIDOR:
        assert jam_edge in r10_edges, f"Shared jam edge {jam_edge} missing from Route 10!"
        assert jam_edge in r2_edges, f"Shared jam edge {jam_edge} missing from Route 2!"

    # Route 2 demonstrative stops from real OSM bus_stop nodes along its path
    r2_stop_nids = [
        1597221357,  # 33 мкр (after jam corridor!)
        1702164006,  # ДОСААФ
        1661939101,  # Музейный центр
        1546703647,  # ДК Строитель
        1670061986,  # магазин 1000 мелочей (20 m from WEB camera!)
        1664004381,  # 50 лет ВЛКСМ
        1664027669,  # Центральный рынок
        1664027661,  # Трансагенство
        2246986141,  # Упр. соцзащиты
        1661939098,  # 32 мкр (eastbound return before 302919418)
    ]
    # Note: for closed loop start/end at node 302919418, start and end stops snap to terminal platform 1661939098/32 мкр
    # Wait: 302919418 is at Быстринская / 30 лет Победы; let's check distance of 1661939098 to 302919418, or add terminal stop at 302919418!
    r2_stops_raw = [
        {"stop_id": "surgut-demo:start-32mkr", "name": "ул. 30 лет Победы / Быстринская (старт)", "position": nodes[302919418][0]},
        *[
            {"stop_id": f"osm:node:{nid}", "name": nodes[nid][1].get("name", f"Stop {nid}"), "position": nodes[nid][0]}
            for nid in r2_stop_nids
        ],
        {"stop_id": "surgut-demo:end-32mkr", "name": "ул. 30 лет Победы / Быстринская (финиш)", "position": nodes[302919418][0]},
    ]

    # Follow Юности and Сибирская, then return from проезд Дружбы at ДК Строитель.
    detour_waypoints = (658397318, 3836975190, 3803298182, 780931933, 1546703649)
    detour_incoming = next(edge for edge in r10_edges if edge[2] == detour_waypoints[0])
    detour_outgoing = next(edge for edge in r10_edges if edge[1] == detour_waypoints[-1])
    detour10_edges = [detour_incoming]
    for start, end in pairwise(detour_waypoints):
        detour10_edges.extend(_bfs(adj, start, end, rules=rules, incoming=detour10_edges[-1]))
    _check_turns([*detour10_edges, detour_outgoing], rules)
    detour10_edges = detour10_edges[1:]
    # Route 2 detour near WEB camera (773698877 -> 654043012 via Дружбы / Студенческая, avoiding main seg_cam2 interior)
    druzhby_node = ways[62629509][0][0]
    detour2_edges = _bfs(adj, 773698877, druzhby_node, rules=rules) + _bfs(adj, druzhby_node, 654043012, rules=rules)

    for itinerary in (r10_edges, r2_edges, BYPASS_GAZPROM_EDGES, detour2_edges):
        _check_turns(itinerary, rules)

    all_edges = {}
    for wid, u, v in r10_edges + r2_edges + BYPASS_GAZPROM_EDGES + detour10_edges + detour2_edges:
        rid = f"osm:{wid}:{u}:{v}"
        if rid not in all_edges:
            all_edges[rid] = {
                "road_id": rid,
                "from_node": str(u),
                "to_node": str(v),
                "coordinates": _way_edge_coords(ways, nodes, wid, u, v),
            }

    cartography = {
        "city_id": "surgut",
        "revision": CART_REVISION,
        "source": ATTRIBUTION,
        "roads": list(all_edges.values()),
        "buildings": [],
    }
    rindex = road_index(cartography)

    r10_road_ids = [f"osm:{w}:{u}:{v}" for w, u, v in r10_edges]
    r2_road_ids = [f"osm:{w}:{u}:{v}" for w, u, v in r2_edges]
    p10 = road_path(rindex, r10_road_ids)
    p2 = road_path(rindex, r2_road_ids)

    t0 = datetime(2026, 11, 28, 8, 0, 0, tzinfo=TZ_PLUS_5)
    r10_stops_a, r10_place_a = _schedule_stops(p10, r10_stops_raw, t0)
    r10_stops_b, r10_place_b = _schedule_stops(p10, r10_stops_raw, t0 + timedelta(minutes=2))
    r2_stops_a, r2_place_a = _schedule_stops(p2, r2_stops_raw, t0 + timedelta(minutes=1))

    plans = [
        {
            "trip_id": "surgut-demo-10-01",
            "route_id": "surgut-10-forward",
            "city_id": "surgut",
            "revision": PLAN_REVISION,
            "road_ids": r10_road_ids,
            "coordinates": p10.points,
            "stops": r10_stops_a,
        },
        {
            "trip_id": "surgut-demo-loop-01",
            "route_id": "surgut-demo-loop",
            "city_id": "surgut",
            "revision": PLAN_REVISION,
            "road_ids": r2_road_ids,
            "coordinates": p2.points,
            "stops": r2_stops_a,
        },
        {
            "trip_id": "surgut-demo-10-02",
            "route_id": "surgut-10-forward",
            "city_id": "surgut",
            "revision": PLAN_REVISION,
            "road_ids": r10_road_ids,
            "coordinates": p10.points,
            "stops": r10_stops_b,
        },
    ]

    all_placements = []
    for trip_id, plist in [
        ("surgut-demo-10-01", r10_place_a),
        ("surgut-demo-loop-01", r2_place_a),
        ("surgut-demo-10-02", r10_place_b),
    ]:
        for item in plist:
            all_placements.append({"trip_id": trip_id, **item})

    model_start = (t0 - timedelta(minutes=2)).isoformat()
    latest = (t0 + timedelta(minutes=60)).isoformat()

    # Detour on surgut-demo-10-02 leg 10 (Музейный центр -> ДК Строитель), plus GPS loss on surgut-demo-loop-01
    detour_start = datetime.fromisoformat(r10_stops_b[10]["departure_at"]) - timedelta(seconds=15)
    detour_end = datetime.fromisoformat(r10_stops_b[10]["departure_at"]) + timedelta(seconds=20)
    # Note: bus-03 runs surgut-demo-10-02 (vehicle_count=3)
    scenario = [
        {
            "vehicle_id": "*",
            "kind": "stop_placement",
            "start_at": model_start,
            "end_at": latest,
            "parameters": {"placements": all_placements},
        },
        {
            "vehicle_id": "bus-03",
            "kind": "route_deviation",
            "start_at": detour_start.isoformat(),
            "end_at": detour_end.isoformat(),
            "parameters": {
                "trip_id": "surgut-demo-10-02",
                "leg_index": 10,
                "road_ids": [f"osm:{w}:{u}:{v}" for w, u, v in detour10_edges],
            },
        },
        {
            "vehicle_id": "bus-02",
            "kind": "gps_loss",
            "start_at": (datetime.fromisoformat(r2_stops_a[3]["departure_at"]) + timedelta(seconds=10)).isoformat(),
            "end_at": (datetime.fromisoformat(r2_stops_a[3]["departure_at"]) + timedelta(seconds=40)).isoformat(),
            "parameters": {"trip_id": "surgut-demo-loop-01"},
        },
    ]

    request = {
        "cartography": cartography,
        "plans": plans,
        "config": {
            "seed": 42,
            "vehicle_count": 3,
            "model_start_at": model_start,
            "sample_interval_s": 10,
            "inputs": {
                "cartography": CART_REVISION,
                "trip_plan": PLAN_REVISION,
                "simulator": ENGINE_V2,
                "analyzer": "fixture-math-1",
                "assessment_rules": "fixture-rules-1",
            },
            "scenario": scenario,
        },
    }

    meta = {
        "source_pbf": str(pbf_path.name),
        "osm_replication": "2026-11-27T21:21:21Z (seq 4020)",
        "web_camera": SURGUT_DEMO_CAMERA,
        "shared_jam_road_ids": [f"osm:{w}:{u}:{v}" for w, u, v in SHARED_JAM_CORRIDOR],
        "opposite_control_road_ids": [f"osm:{w}:{u}:{v}" for w, u, v in seg_eb],
        "bypass_gazprom_leg11_12_road_ids": [f"osm:{w}:{u}:{v}" for w, u, v in BYPASS_GAZPROM_EDGES],
        "detour_leg10_road_ids": [f"osm:{w}:{u}:{v}" for w, u, v in detour10_edges],
        "detour_loop_camera_road_ids": [f"osm:{w}:{u}:{v}" for w, u, v in detour2_edges],
        "length_reference": "WGS84",
        "route_10_length_m": round(SimPath(p10.points, geodesic=True).length, 2),
        "route_2_length_m": round(SimPath(p2.points, geodesic=True).length, 2),
    }
    return request, meta


def build_surgut_return_template(pbf_path: Path) -> dict:
    """Build Route 10 return template (Университет -> п. Финский) for multi-turn fleet dispatch."""
    nodes, ways, rel10_members, restrictions = _load_osm(pbf_path)
    rules = _turn_rules(restrictions)
    adj = _build_split_graph(ways)
    # The terminal at index 13 belongs to both legs. The following platform
    # (проспект Ленина) is already half a kilometre into the return journey.
    plats = [ref for t, ref, role in rel10_members if t == "n" and role.startswith(("platform", "stop"))][13:]
    adj_nodes = list(adj.keys())
    waypoints = [3818367098]
    for nid in plats[1:-1]:
        pos = nodes[nid][0]
        best = min(adj_nodes, key=lambda u: hypot(*vector(nodes[u][0], pos)))
        if best != waypoints[-1]:
            waypoints.append(best)
    waypoints.extend([347329835, 10727828554])
    ret_edges = []
    for a, b in zip(waypoints, waypoints[1:]):
        ret_edges.extend(_bfs(adj, a, b, rules=rules, incoming=ret_edges[-1] if ret_edges else None))
    _check_turns(ret_edges, rules)

    roads = {}
    for wid, u, v in ret_edges:
        rid = f"osm:{wid}:{u}:{v}"
        if rid not in roads:
            roads[rid] = {
                "road_id": rid,
                "from_node": str(u),
                "to_node": str(v),
                "coordinates": _way_edge_coords(ways, nodes, wid, u, v),
            }
    rindex = road_index({"roads": list(roads.values())})
    ret_road_ids = [f"osm:{w}:{u}:{v}" for w, u, v in ret_edges]
    p_ret = road_path(rindex, ret_road_ids)
    stops_raw = [
        {"stop_id": f"osm:node:{nid}", "name": nodes[nid][1].get("name", f"Stop {nid}"), "position": nodes[nid][0]}
        for nid in plats
    ]
    t0 = datetime(2026, 11, 28, 8, 30, 0, tzinfo=TZ_PLUS_5)
    stops_sched, placements = _schedule_stops(p_ret, stops_raw, t0)
    return {
        "roads": list(roads.values()),
        "plan": {
            "trip_id": "surgut-10-return-template",
            "route_id": "surgut-10-return",
            "city_id": "surgut",
            "revision": PLAN_REVISION,
            "road_ids": ret_road_ids,
            "coordinates": p_ret.points,
            "stops": stops_sched,
        },
        "placements": placements,
    }


DEMO_ZONES = {
    "web_camera": [73.392, 61.247, 73.410, 61.258],
    "shared_jam_corridor": [73.433, 61.253, 73.448, 61.259],
    "detour_corridor": [73.403, 61.241, 73.414, 61.251],
}


def write_demo_map(pbf, request, meta, return_template, output, report):
    buildings, audit = extract_buildings(pbf, bboxes=list(DEMO_ZONES.values()), levels_height_m=None)
    cart = request["cartography"]
    layer = cart | {"roads": surgut_fleet_roads(cart, return_template["roads"]), "buildings": buildings}
    output.write_text(json.dumps(layer, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")

    def inside(position, bbox):
        lon, lat = position
        return bbox[0] <= lon <= bbox[2] and bbox[1] <= lat <= bbox[3]

    stops = {}
    for plan in [*request["plans"], return_template["plan"]]:
        for stop in plan["stops"]:
            zones = [name for name, bbox in DEMO_ZONES.items() if inside(stop["position"], bbox)]
            if zones:
                stops[stop["stop_id"]] = {key: stop[key] for key in ("stop_id", "name", "position")} | {"zones": zones}
    xs, ys = zip(*(pt for building in buildings for pt in building["outline"]))
    audit.update({
        "city_id": cart["city_id"], "revision": cart["revision"], "source": cart["source"],
        "source_pbf": pbf.name, "osm_replication": meta["osm_replication"],
        "web_camera": SURGUT_DEMO_CAMERA, "layer_file": output.name,
        "layer_byte_size": output.stat().st_size, "road_count": len(layer["roads"]),
        "buildings_bbox": [min(xs), min(ys), max(xs), max(ys)],
        "zones": [{"name": name, "bbox": bbox,
                   "building_count": sum(any(inside(pt, bbox) for pt in b["outline"]) for b in buildings)}
                  for name, bbox in DEMO_ZONES.items()],
        "key_road_ids": {k: v for k, v in meta.items() if k.endswith("_road_ids")},
        "key_stops_in_zones": list(stops.values()),
    })
    report.write_text(json.dumps(audit, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--pbf", type=Path, default=Path("data/generated/sim-surgut-pack/data/surgut-source.osm.pbf"))
    parser.add_argument("--output", type=Path, default=Path("data/simulation/surgut-demo-input.json"))
    parser.add_argument("--meta", type=Path, default=Path("data/simulation/surgut-demo-meta.json"))
    parser.add_argument("--return-template", type=Path, default=Path("data/simulation/surgut-return-template.json"))
    parser.add_argument("--map-output", type=Path, default=Path("data/simulation/surgut-cartography.json"))
    parser.add_argument("--map-report", type=Path, default=Path("data/simulation/surgut-cartography-report.json"))
    args = parser.parse_args()

    request, meta = build_surgut_demo(args.pbf)
    args.output.write_text(json.dumps(request, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    args.meta.write_text(json.dumps(meta, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    ret_tpl = build_surgut_return_template(args.pbf)
    args.return_template.write_text(json.dumps(ret_tpl, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    write_demo_map(args.pbf, request, meta, ret_tpl, args.map_output, args.map_report)
    print(json.dumps(meta, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
