"""Local Marshrut adapter to the repository's computed SIM and MATH ports."""

from __future__ import annotations

import hashlib
import json
import math
import os
import sys
from collections import defaultdict
from copy import deepcopy
from datetime import datetime, timedelta, timezone
from pathlib import Path
from tempfile import NamedTemporaryFile

ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(ROOT))

from backend.analysis.route_progress import METHOD_REVISION
from backend.analysis.route_metrics import nearest_route_positions
from backend.analysis.verdict import RULES_REVISION, analyze_trip
from backend.simulation import simulate
from backend.simulation.engine import trip_route_choices
from backend.simulation.fleet import (
    SURGUT_META,
    generate_surgut_fleet,
    generate_surgut_showcase,
)

SCHEMA = "marshrut-sim-v2"
CACHE_REVISION = 9
MAX_VEHICLES = 200
MAX_TRIPS = 400
SURGUT_TZ = timezone(timedelta(hours=5))
CENTER = [73.4384, 61.2545]
ROUTES = {
    "surgut-10-forward": ("№ 10", "Посёлок Финский → Университет", "#326eb0"),
    "surgut-10-return": ("№ 10 обр.", "Университет → Посёлок Финский", "#54839f"),
    "surgut-demo-loop": ("№ 2", "Кольцо 32-го микрорайона", "#34816d"),
}
META = json.loads(SURGUT_META.read_text(encoding="utf-8"))
ALTERNATIVES = {
    "museum": ("surgut-10-forward", "detour_leg10_road_ids", {"leg_index": 10}),
    "gazprom": ("surgut-10-forward", "bypass_gazprom_leg11_12_road_ids", {"leg_index": 11, "end_leg_index": 12}),
}
ALTERNATIVE_LABELS = {
    "museum": "Объезд у Музейного центра",
    "gazprom": "Минуя остановку «Газпром»",
}
ROUTE_STARTS = {
    "mixed": ["surgut-10-forward", "surgut-demo-loop"],
    "route-10": ["surgut-10-forward"],
    "route-2": ["surgut-demo-loop"],
}
RETURN_LEGS = {
    "surgut-10-forward": "surgut-10-return",
    "surgut-10-return": "surgut-10-forward",
    "surgut-demo-loop": "surgut-demo-loop",
}
DEFAULT_THRESHOLD = 150


def instant(value: str) -> datetime:
    return datetime.fromisoformat(value.replace("Z", "+00:00"))


def vehicle_id(index: int) -> str:
    return f"bus-{index + 1:02d}"


def number(value, name, minimum, maximum, *, integer=False):
    if (type(value) not in (int, float) or not math.isfinite(value)
            or not minimum <= value <= maximum or (integer and type(value) is not int)):
        raise ValueError(f"{name}: допустимо от {minimum} до {maximum}")
    return value


def stamp(start: datetime, seconds: float) -> str:
    return (start + timedelta(seconds=seconds)).isoformat()


def key_for(value: dict) -> str:
    return hashlib.sha256(json.dumps(value, sort_keys=True, separators=(",", ":")).encode()).hexdigest()


def write_json(path: Path, value) -> None:
    with NamedTemporaryFile(mode="w", encoding="utf-8", dir=path.parent, delete=False) as tmp:
        json.dump(value, tmp, ensure_ascii=False, separators=(",", ":"), allow_nan=False)
    os.replace(tmp.name, path)


def shift_start(request: dict, date: str, clock: str) -> None:
    config = request["config"]
    start = instant(config["model_start_at"])
    target = instant(f"{date}T{clock}:00+05:00")
    delta = target - start
    config["model_start_at"] = target.isoformat()
    for plan in request["plans"]:
        for stop in plan["stops"]:
            for name in ("arrival_at", "departure_at"):
                stop[name] = (instant(stop[name]) + delta).isoformat()
    for event in config["scenario"]:
        for name in ("start_at", "end_at"):
            event[name] = (instant(event[name]) + delta).isoformat()


def route_catalog() -> dict:
    example = generate_surgut_fleet(vehicles=2, trips=4)
    routes = []
    for plan in example["plans"][:3]:
        route = plan["route_id"]
        number_label, title, _ = ROUTES[route]
        routes.append({
            "route_id": route, "number": number_label, "label": title,
            "next_route_id": RETURN_LEGS[route],
            "stops": [{"stop_id": stop["stop_id"], "name": stop["name"]} for stop in plan["stops"]],
        })
    return {
        "engine": example["config"]["inputs"]["simulator"], "routes": routes,
        "default_routes": ROUTE_STARTS["mixed"],
        "max_vehicles": MAX_VEHICLES, "max_trips": MAX_TRIPS,
        "alternatives": [{"id": id_, "route_id": route, "label": ALTERNATIVE_LABELS[id_]}
                         for id_, (route, _, _) in ALTERNATIVES.items()],
        "roads": [road["road_id"] for road in example["cartography"]["roads"]],
    }


def choose_routes(request: dict, route_starts: list[str]) -> None:
    example = generate_surgut_fleet(vehicles=2, trips=4)
    templates = {plan["route_id"]: plan for plan in example["plans"][:3]}

    config = request["config"]
    original_plans = request["plans"]
    placements_by_template = defaultdict(list)
    for event in example["config"]["scenario"]:
        if event["kind"] == "stop_placement":
            for item in event["parameters"]["placements"]:
                placements_by_template[item["trip_id"]].append(item)
    previous_end = {}
    original_end = {}
    plans, placements = [], []
    for index, previous_plan in enumerate(original_plans):
        bus, turn = index % config["vehicle_count"], index // config["vehicle_count"]
        initial = route_starts[bus % len(route_starts)]
        plan = deepcopy(templates[RETURN_LEGS[initial] if turn % 2 else initial])
        source_trip = plan["trip_id"]
        plan["trip_id"] = previous_plan["trip_id"]
        release = instant(previous_plan["stops"][0]["arrival_at"])
        if bus in previous_end:
            release = previous_end[bus] + (release - original_end[bus])
        delta = release - instant(plan["stops"][0]["arrival_at"])
        for stop in plan["stops"]:
            for name in ("arrival_at", "departure_at"):
                stop[name] = (instant(stop[name]) + delta).isoformat()
        previous_end[bus] = instant(plan["stops"][-1]["departure_at"])
        original_end[bus] = instant(previous_plan["stops"][-1]["departure_at"])
        plans.append(plan)
        placements.extend(item | {"trip_id": plan["trip_id"]} for item in placements_by_template[source_trip])
    request["plans"] = plans
    config["inputs"]["trip_plan"] += "+" + "+".join(route_starts)
    for event in config["scenario"]:
        if event["kind"] == "stop_placement":
            event["parameters"]["placements"] = placements
            event["end_at"] = (max(previous_end.values()) + timedelta(minutes=5)).isoformat()


def fleet_input(settings: dict) -> dict:
    vehicles = number(settings["vehicles"], "Автобусы", 1, MAX_VEHICLES, integer=True)
    trips = number(settings["trips"], "Рейсы", vehicles, MAX_TRIPS, integer=True)
    fleet = {
        "vehicles": vehicles,
        "trips": trips,
        "headway_s": number(settings["headway_s"], "Интервал выпуска", 1, 1800),
        "seed": number(settings["seed"], "Seed", 0, 2147483647, integer=True),
        "sample_interval_s": number(settings["sample_interval_s"], "Шаг телеметрии", 1, 600),
    }
    request = generate_surgut_fleet(**fleet)
    legacy = ROUTE_STARTS.get(settings.get("route", "mixed"), [])
    routes = settings.get("routes", legacy[:vehicles])
    if (not isinstance(routes, list) or not 1 <= len(routes) <= min(len(ROUTES), vehicles)
            or any(not isinstance(route, str) or route not in ROUTES for route in routes)
            or len(set(routes)) != len(routes)):
        raise ValueError("Выбери направления выпуска и выдели хотя бы один автобус на каждое")
    if routes != ROUTE_STARTS["mixed"]:
        choose_routes(request, routes)

    shift_start(request, settings["date"], settings["start"])
    config = request["config"]
    start = instant(config["model_start_at"])
    last_stop = max(instant(plan["stops"][-1]["departure_at"]) for plan in request["plans"])
    profile_end = (last_stop + timedelta(days=1)).isoformat()

    for name in ("motion_profile", "telemetry_profile"):
        values = settings.get(name, {})
        for field in ("moving_interval_s", "stopped_interval_s"):
            if field in values:
                number(values[field], field, 1, 600)
        if values:
            config["scenario"].append({
                "vehicle_id": "*", "kind": name, "start_at": start.isoformat(),
                "end_at": profile_end, "parameters": values,
            })

    events = settings.get("events", [])
    if not isinstance(events, list) or len(events) > 100:
        raise ValueError("В одном прогоне доступно до 100 событий")
    for event in events:
        kind = event["kind"]
        params = dict(event.get("parameters", {}))
        vehicle = number(event["vehicle"], "Номер автобуса", 0 if kind == "traffic" else 1, vehicles, integer=True)
        begin = number(event["second"], "Начало события", 0, 2 * 86400)
        duration = number(event["duration"], "Длительность события", 0.001, 86400)
        variant = params.pop("alternative", None)
        ordinal = params.pop("trip_number", None)
        if ordinal is not None or kind in {"route_deviation", "shortcut", "stop_pass_through", "departure_offset"}:
            if not vehicle:
                raise ValueError("Для события отдельного рейса выбери автобус")
            available = request["plans"][vehicle - 1::vehicles]
            if variant:
                route, roads, legs = ALTERNATIVES[variant]
                available = [plan for plan in available if plan["route_id"] == route]
                params.update(legs, road_ids=META[roads])
            ordinal = number(1 if ordinal is None else ordinal, "Номер рейса автобуса", 1, MAX_TRIPS, integer=True)
            if ordinal > len(available):
                raise ValueError(f"У автобуса {vehicle} нет рейса с выбранным номером или объездом")
            plan = available[ordinal - 1]
            params["trip_id"] = plan["trip_id"]
            if kind == "stop_pass_through":
                number(params.get("stop_index"), "Индекс остановки", 1, len(plan["stops"]) - 1, integer=True)
        if kind == "traffic" and params.pop("shared_corridor", False):
            params["road_ids"] = META["shared_jam_road_ids"]
        config["scenario"].append({
            "vehicle_id": vehicle_id(vehicle - 1) if vehicle else "*",
            "kind": kind, "start_at": stamp(start, begin), "end_at": stamp(start, begin + duration),
            "parameters": params,
        })
    return request


def preset_input(preset: str) -> dict:
    if preset == "surgut-showcase":
        return generate_surgut_showcase()
    if preset != "surgut-100":
        raise ValueError("Неизвестный набор Сургута")
    request = generate_surgut_fleet(vehicles=100, trips=200, headway_s=5)
    start = instant(request["config"]["model_start_at"])
    for vehicle, kind, begin, end, params in [
        ("*", "telemetry_profile", 0, 86400, {"default_accuracy_m": 5}),
        ("*", "traffic", 1260, 1560, {"speed_factor": .35, "road_ids": META["shared_jam_road_ids"]}),
        ("bus-02", "gps_drift", 1300, 1420, {"sigma_m": 8, "tau_s": 30}),
        ("bus-05", "delivery_outage", 1320, 1365, {"flush_step_s": 1}),
        ("bus-11", "gps_loss", 1340, 1380, {}),
    ]:
        request["config"]["scenario"].append({
            "vehicle_id": vehicle, "kind": kind, "start_at": stamp(start, begin),
            "end_at": stamp(start, end), "parameters": params,
        })
    forward = [(index, plan) for index, plan in enumerate(request["plans"][:100])
               if plan["route_id"] == "surgut-10-forward"]
    for index, plan in forward[::12][:4]:
        vehicle = vehicle_id(index)
        begin = plan["stops"][9]["arrival_at"]
        end = (instant(plan["stops"][12]["departure_at"]) + timedelta(minutes=4)).isoformat()
        trip = {"trip_id": plan["trip_id"]}
        request["config"]["scenario"].extend([
            {"vehicle_id": vehicle, "kind": "route_deviation", "start_at": begin, "end_at": end,
             "parameters": trip | {"leg_index": 10, "road_ids": META["detour_leg10_road_ids"]}},
            {"vehicle_id": vehicle, "kind": "telemetry_profile", "start_at": begin, "end_at": end,
             "parameters": trip | {"moving_interval_s": 1}},
        ])
    return request


def math_report(plan: dict, vehicle: str, deliveries: list, start: datetime, threshold: float, *, nominal: bool) -> dict:
    observations = {}
    first_receipt = {}
    for delivery in deliveries:
        observation = delivery["observation"]
        oid = observation["observation_id"]
        observations.setdefault(oid, observation)
        first_receipt.setdefault(oid, (instant(delivery["received_at"]) - start).total_seconds())

    def second(at: str) -> float:
        return (instant(at) - start).total_seconds()

    def available(ids: list, at: str) -> float:
        return max(second(at), *(first_receipt[oid] for oid in ids)) if ids else second(at)

    result = analyze_trip(
        {"plan": plan, "observations": [delivery["observation"] for delivery in deliveries]},
        vehicle_id=vehicle,
        deviation_settings={"exit_distance_m": threshold, "nominal_sim_accuracy": nominal},
    )
    analysis = result["analysis"]
    assessment = analysis["assessment"]
    distances = {point["observation_id"]: point["distance_to_route_m"]
                 for point in analysis["processed"] if point["quality"] == "observed"}
    outside = {oid: meters for oid, meters in distances.items()
               if (observations[oid]["accuracy_m"] is not None or nominal)
               and meters > threshold + (observations[oid]["accuracy_m"] or 0)}
    deviations = []
    peak_ids = []
    for event in analysis["events"]:
        if event["kind"] != "route_deviation":
            continue
        start_s, end_s = second(event["start_at"]), second(event["end_at"])
        evidence = sorted(
            (second(observations[oid]["measured_at"]), oid) for oid in event["evidence_ids"]
        )
        track_ids = [oid for at, oid in evidence if start_s <= at <= end_s]
        peak = next((oid for oid in track_ids if distances[oid] == event["max_distance_m"]), None)
        track = [observations[oid]["position"] for oid in track_ids]
        deviations.append({
            "event_id": event["event_id"],
            "start_s": start_s, "end_s": end_s,
            "duration_s": event["duration_s"],
            "available_s": available(event["evidence_ids"], event["end_at"]),
            "max_distance_m": event["max_distance_m"],
            "route_part_id": event["route_part_id"],
            "start_position": next((observations[oid]["position"] for at, oid in evidence if at == start_s), None),
            "end_position": next((observations[oid]["position"] for at, oid in evidence if at == end_s), None),
            "track": track,
        })
        peak_ids.append(peak)
    anchor_ids = list(dict.fromkeys([*outside, *(oid for oid in peak_ids if oid)]))
    anchors = dict(zip(anchor_ids, nearest_route_positions(
        plan["coordinates"], [observations[oid]["position"] for oid in anchor_ids],
    ), strict=True))
    for deviation, peak in zip(deviations, peak_ids, strict=True):
        if peak:
            deviation["peak"] = {
                "position": observations[peak]["position"], "plan_position": anchors[peak],
                "at_s": second(observations[peak]["measured_at"]),
            }
    stops = [{
        "stop_id": stop["stop_id"], "name": planned["name"], "position": planned["position"],
        "planned_at": stop["planned_at"], "actual_at": stop["actual_at"], "status": stop["status"],
        "available_s": available(stop["evidence_ids"], stop["actual_at"] or stop["planned_at"]),
        "schedule_status": stop["schedule_status"],
    } for stop, planned in zip(result["schedule"]["stops"], plan["stops"], strict=True)]
    return {
        "mode": analysis["mode"],
        "verdict": assessment["verdict"],
        "stop_coverage": assessment["stop_coverage"],
        "rules_revision": assessment["rules_revision"],
        "data_quality": assessment["data_quality"],
        "reasons": assessment["reasons"],
        "deviations": deviations,
        "stops": stops,
        "gaps": result["route"]["gaps"],
        "outlier_ids": sorted(observations.keys() - distances.keys()),
        "outside": outside,
        "outside_plan": {oid: anchors[oid] for oid in outside},
    }


def build_bundle(request: dict, settings: dict | None, preset: str | None, key: str, result: dict) -> dict:
    config = request["config"]
    start = instant(config["model_start_at"])
    threshold = settings["threshold"] if settings else DEFAULT_THRESHOLD

    def second(at: str) -> float:
        return (instant(at) - start).total_seconds()

    deliveries = result["deliveries"]
    by_trip = defaultdict(list)
    for delivery in deliveries:
        by_trip[delivery["observation"]["trip_id"]].append(delivery)
    route_facts = {row["trip_id"]: row["positions"] for row in result["ground_truth"]}
    route_choices = trip_route_choices(request)
    routes = {}
    trips = []
    for index, plan in enumerate(request["plans"]):
        route = plan["route_id"]
        label, title, color = ROUTES[route]
        routes.setdefault(route, {
            "route_id": route, "label": title, "color": color, "coordinates": plan["coordinates"],
            "stops": [{"stop_id": s["stop_id"], "name": s["name"], "position": s["position"]} for s in plan["stops"]],
        })
        vid = vehicle_id(index % config["vehicle_count"])
        packets = by_trip[plan["trip_id"]]
        report = math_report(plan, vid, packets, start, threshold, nominal=True)
        facts = route_facts[plan["trip_id"]]
        trips.append({
            "vehicle_id": vid, "trip_id": plan["trip_id"], "route_id": route, "route_label": label,
            "start_s": second(facts[0]["model_at"]),
            "end_s": max(second(facts[-1]["model_at"]), second(packets[-1]["received_at"]) if packets else 0),
            "math": report,
            "route_choices": route_choices.get(plan["trip_id"], []),
        })

    roads = {road["road_id"]: road for road in request["cartography"]["roads"]}
    traffic = []
    for event in config["scenario"]:
        if event["kind"] != "traffic":
            continue
        ids = event["parameters"].get("road_ids", [])
        lines = []
        for rid in ids:
            coords = roads[rid]["coordinates"]
            if lines and lines[-1][-1] == coords[0]:
                lines[-1].extend(coords[1:])
            else:
                lines.append(list(coords))
        traffic.append({
            "start_s": second(event["start_at"]), "end_s": second(event["end_at"]),
            "coordinates": lines, "vehicle_id": event["vehicle_id"],
        })

    starts = []
    for trip in trips:
        packets = by_trip[trip["trip_id"]]
        if packets:
            starts += [(second(packets[0]["received_at"]), 1), (second(packets[-1]["received_at"]), -1)]
    peak, best, active = 0, 0, 0
    for at, change in sorted(starts, key=lambda item: (item[0], -item[1])):
        active += change
        if active > best:
            peak, best = at, active

    return {
        "schema": SCHEMA, "id": preset or "local", "run_id": key, "mode": result["mode"],
        "meta": {
            "vehicles": config["vehicle_count"], "trips": len(trips), "deliveries": len(deliveries),
            "start_at": config["model_start_at"], "duration_s": math.ceil(max(t["end_s"] for t in trips)),
            "peak_at_s": peak, "first_event_s": traffic[0]["start_s"] if traffic else 0,
            "sample_interval_s": config["sample_interval_s"], "seed": config["seed"], "inputs": config["inputs"],
            "threshold_m": threshold,
        },
        "center": CENTER, "routes": list(routes.values()), "trips": trips, "traffic": traffic,
        "deliveries": deliveries, "settings": settings,
    }


def import_track(cache: Path, payload: dict) -> str:
    points = payload["points"]
    if not isinstance(points, list) or not 1 <= len(points) <= 150_000:
        raise ValueError("Импорт принимает от 1 до 150 000 точек")
    route = payload["route"]
    key = key_for({"revision": CACHE_REVISION, "import": payload, "analyzer": METHOD_REVISION})
    directory = cache / key
    if (directory / "run.json").is_file():
        return key

    templates = generate_surgut_fleet(vehicles=2, trips=4)["plans"]
    template = next((plan for plan in templates if plan["route_id"] == route), None)
    if template:
        label, title, color = ROUTES[route]
    else:
        legacy = json.loads((ROOT / "frontend/marshrut/data/routes.json").read_text(encoding="utf-8"))
        shape = next((item for item in legacy if item["id"] == route), None)
        if shape is None:
            raise ValueError("Выбери плановую трассу для импорта")
        template = deepcopy(templates[0])
        template.update(route_id=route, coordinates=shape["shape"], road_ids=["legacy-reference"], revision="web-route-12-demo-1")
        names = ["СурГУ", "Университетская", "Сибирская улица", "Центральный район", "Улица Маяковского",
                 "Улица 30 лет Победы", "Проспект Мира", "Бульвар Свободы", "Площадь", "Биг-Бен"]
        if route != "12":
            names.reverse()
        epoch = instant(templates[0]["stops"][0]["arrival_at"])
        template["stops"] = [
            {"stop_id": f"legacy-{i+1}", "name": name,
             "position": shape["shape"][round(i * (len(shape["shape"]) - 1) / 9)],
             "arrival_at": stamp(epoch, i * 395), "departure_at": stamp(epoch, i * 395 + 45)}
            for i, name in enumerate(names)
        ]
        label, title, color = "№ 12", shape["name"], "#326eb0"

    points.sort(key=lambda item: instant(item["timestamp"]))
    start = instant(points[0]["timestamp"])
    by_vehicle = defaultdict(list)
    deliveries = []
    for index, row in enumerate(points):
        vehicle = row["vehicle_id"]
        if not isinstance(vehicle, str) or not 1 <= len(vehicle.strip()) <= 128:
            raise ValueError("Некорректный идентификатор автобуса")
        part = by_vehicle[vehicle]
        if part and instant(part[-1]["received_at"]) >= instant(row["timestamp"]):
            raise ValueError(f"{vehicle}: ожидаются разные времена измерений")
        delivery = {
            "received_at": row["timestamp"],
            "observation": {
                "observation_id": f"import-{index+1}", "vehicle_id": vehicle,
                "trip_id": f"import-trip-{len(by_vehicle):02d}" if not part else part[0]["observation"]["trip_id"],
                "measured_at": row["timestamp"], "position": [row["longitude"], row["latitude"]],
                "speed_kmh": row["speed_kmh"], "heading_deg": row["course"], "accuracy_m": None,
            },
        }
        part.append(delivery)
        deliveries.append(delivery)

    trips = []
    for vehicle, packets in by_vehicle.items():
        trip_id = packets[0]["observation"]["trip_id"]
        trip_start = instant(packets[0]["received_at"])
        origin = instant(template["stops"][0]["arrival_at"])
        stops = [
            stop | {name: stamp(trip_start, (instant(stop[name]) - origin).total_seconds()) for name in ("arrival_at", "departure_at")}
            for stop in template["stops"]
        ]
        plan = template | {"trip_id": trip_id, "stops": stops}
        trips.append({
            "vehicle_id": vehicle, "trip_id": trip_id, "route_id": route, "route_label": label,
            "start_s": (trip_start - start).total_seconds(),
            "end_s": (instant(packets[-1]["received_at"]) - start).total_seconds(),
            "math": math_report(plan, vehicle, packets, start, DEFAULT_THRESHOLD, nominal=False),
        })

    bundle = {
        "schema": SCHEMA, "id": "import", "run_id": key, "mode": "computed",
        "meta": {
            "vehicles": len(trips), "trips": len(trips), "deliveries": len(deliveries), "start_at": start.isoformat(),
            "duration_s": math.ceil(max(trip["end_s"] for trip in trips)), "peak_at_s": 0, "first_event_s": 0,
            "sample_interval_s": 0, "seed": 0, "threshold_m": DEFAULT_THRESHOLD,
            "inputs": {"trip_plan": template["revision"], "analyzer": METHOD_REVISION, "assessment_rules": RULES_REVISION},
        },
        "center": deliveries[0]["observation"]["position"],
        "routes": [{"route_id": route, "label": title, "color": color, "coordinates": template["coordinates"],
                    "stops": [{"stop_id": s["stop_id"], "name": s["name"], "position": s["position"]} for s in template["stops"]]}],
        "trips": trips, "deliveries": deliveries, "traffic": [], "settings": None,
    }
    directory.mkdir(parents=True, exist_ok=True)
    write_json(directory / "run.json", bundle)
    return key


def run(cache: Path, body: dict) -> str:
    if "import" in body:
        return import_track(cache, body["import"])
    preset = body.get("preset")
    settings = None if preset else body["settings"]
    if settings:
        number(settings["threshold"], "Порог схода", 1, 2000)
    request = preset_input(preset) if preset else fleet_input(settings)
    request["config"]["inputs"].update(analyzer=METHOD_REVISION, assessment_rules=RULES_REVISION)
    key = key_for({"revision": CACHE_REVISION, "input": request, "preset": preset, "settings": settings})
    directory = cache / key
    if (directory / "run.json").is_file():
        return key
    result = simulate(request)
    if result["mode"] != "computed":
        raise RuntimeError("SIM did not run in computed mode")
    bundle = build_bundle(request, settings, preset, key, result)
    directory.mkdir(parents=True, exist_ok=True)
    write_json(directory / "input.json", request)
    write_json(directory / "qa-ground-truth.json", {"run_id": key, "ground_truth": result["ground_truth"]})
    write_json(directory / "run.json", bundle)
    return key


if __name__ == "__main__":
    try:
        result = route_catalog() if sys.argv[1] == "--catalog" else {"key": run(Path(sys.argv[1]), json.load(sys.stdin))}
        print(json.dumps(result))
    except (ValueError, KeyError, TypeError, OverflowError) as error:
        print(json.dumps({"error": str(error)}, ensure_ascii=False))
