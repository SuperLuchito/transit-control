from bisect import bisect_right
from collections.abc import Callable
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from itertools import chain
from math import hypot, inf, isfinite, sqrt

from contracts.fixtures import JsonObject

from .geometry import TRACE_EPSILON_M, Path, project_stops_to_path, road_index, road_path, vector, vertices
from .scenario import CONFIG_KINDS, MOTION_KINDS, ROUTE_KINDS, Event, number, read_events
from .telemetry import Fix, TelemetryContext, deliver, measure, sample_ticks

REVISION = "sim-engine-1"
ENGINE_V2 = "sim-engine-2"
SUPPORTED_REVISIONS = {REVISION, ENGINE_V2}
MAX_SPEED_M_S = 12
MICROSECONDS = 1_000_000
TURNAROUND_GAP_M = 30.0
Spans = dict[int, list[tuple[float, float]]]


@dataclass(frozen=True)
class MotionProfile:
    """Kinematic limits for sim-engine-2 vehicles."""

    acceleration_m_s2: float = 1.0
    deceleration_m_s2: float = 1.0
    max_speed_m_s: float = float(MAX_SPEED_M_S)

    def __post_init__(self) -> None:
        for name in ("acceleration_m_s2", "deceleration_m_s2", "max_speed_m_s"):
            value = getattr(self, name)
            if type(value) not in (int, float) or not isfinite(value) or value <= 0:
                raise ValueError(f"MotionProfile {name} must be a positive finite number")


@dataclass(frozen=True)
class Motion:
    path: Path
    ramp: float
    duration: float
    accel: float = 1.0
    decel: float = 1.0
    accel_time: float = 0.0
    decel_start: float = 0.0
    legacy: bool = True

    @property
    def cruise(self) -> float:
        return self.ramp

    @property
    def is_triangular(self) -> bool:
        return self.decel_start <= self.accel_time + 1e-12

    @classmethod
    def for_leg(
        cls,
        path: Path,
        planned: Path,
        allotted_s: float,
        profile: MotionProfile | None = None,
    ) -> "Motion":
        if profile is None:
            # With 1 m/s² acceleration, ramp time in seconds equals cruise speed in m/s.
            length = planned.length
            duration = max(allotted_s, 2 * sqrt(length))
            cruise = min(MAX_SPEED_M_S, 2 * length / (duration + sqrt(max(0, duration**2 - 4 * length))))
            ramp = min(cruise, sqrt(path.length))
            total = path.length / ramp + ramp
            return cls(path, ramp, total, 1.0, 1.0, ramp, total - ramp, True)

        a = float(profile.acceleration_m_s2)
        d = float(profile.deceleration_m_s2)
        v_max = float(profile.max_speed_m_s)
        kappa = 0.5 * (1.0 / a + 1.0 / d)
        length = planned.length
        min_planned_dur = 2.0 * sqrt(kappa * length)
        if allotted_s <= min_planned_dur:
            planned_cruise = min(v_max, sqrt(length / kappa))
        else:
            disc = max(0.0, allotted_s * allotted_s - 4.0 * kappa * length)
            planned_cruise = min(v_max, 2.0 * length / (allotted_s + sqrt(disc)))
        v_tri = sqrt(path.length / kappa)
        if planned_cruise >= v_tri or path.length - kappa * planned_cruise * planned_cruise <= 1e-11:
            cruise = v_tri
            accel_time = cruise / a
            decel_start = accel_time
            total = accel_time + cruise / d
        else:
            cruise = planned_cruise
            accel_time = cruise / a
            decel_time = cruise / d
            accel_dist = 0.5 * cruise * accel_time
            decel_dist = 0.5 * cruise * decel_time
            cruise_dist = max(0.0, path.length - accel_dist - decel_dist)
            decel_start = accel_time + cruise_dist / cruise
            total = decel_start + decel_time
        return cls(path, cruise, total, a, d, accel_time, decel_start, False)

    def distance_speed(self, elapsed: float) -> tuple[float, float]:
        elapsed = max(0.0, min(self.duration, elapsed))
        if self.legacy:
            remaining = self.duration - elapsed
            if elapsed < self.ramp:
                return elapsed**2 / 2, elapsed
            if remaining < self.ramp:
                return self.path.length - remaining**2 / 2, remaining
            return self.ramp * (elapsed - self.ramp / 2), self.ramp

        if elapsed <= self.accel_time:
            return 0.5 * self.accel * elapsed * elapsed, self.accel * elapsed
        if elapsed <= self.decel_start:
            accel_dist = 0.5 * self.accel * self.accel_time * self.accel_time
            return accel_dist + self.ramp * (elapsed - self.accel_time), self.ramp
        remaining = max(0.0, self.duration - elapsed)
        return self.path.length - 0.5 * self.decel * remaining * remaining, self.decel * remaining

    def fix(self, elapsed: float, factor: float) -> Fix:
        distance, speed = self.distance_speed(elapsed)
        position, heading = self.path.at(distance)
        return position, speed * factor, heading

    def reaches(self, distance: float) -> float:
        if self.legacy:
            ramp_distance = self.ramp**2 / 2
            if distance <= ramp_distance:
                return sqrt(2 * distance)
            if self.path.length - distance <= ramp_distance:
                return self.duration - sqrt(2 * (self.path.length - distance))
            return distance / self.ramp + self.ramp / 2

        distance = max(0.0, min(self.path.length, distance))
        accel_dist = 0.5 * self.accel * self.accel_time * self.accel_time
        decel_time = self.duration - self.decel_start
        decel_dist = 0.5 * self.decel * decel_time * decel_time
        if distance <= accel_dist:
            return sqrt(2.0 * distance / self.accel)
        if self.path.length - distance <= decel_dist:
            return self.duration - sqrt(2.0 * max(0.0, self.path.length - distance) / self.decel)
        return self.accel_time + (distance - accel_dist) / self.ramp


@dataclass(frozen=True)
class Phase:
    start: float
    end: float
    motion: Motion
    elapsed: float
    factor: float

    def fix(self, at: float) -> Fix:
        time = min(self.end, max(self.start, at))
        return self.motion.fix(self.elapsed + (time - self.start) * self.factor, self.factor)


@dataclass(frozen=True)
class Segment:
    """Piecewise-constant-acceleration motion segment for sim-engine-2."""

    start: float
    end: float
    s0: float
    v0: float
    acc: float
    path: Path | None = None

    def state(self, at: float) -> tuple[float, float]:
        dt = min(self.end, max(self.start, at)) - self.start
        s = self.s0 + self.v0 * dt + 0.5 * self.acc * dt * dt
        v = max(0.0, self.v0 + self.acc * dt)
        return s, v

    def fix(self, at: float) -> Fix:
        if self.path is None:
            raise ValueError("Segment.fix requires a path")
        s, v = self.state(at)
        position, heading = self.path.at(s)
        return position, v, heading


def _record_executed(executed: Spans, applied: list[Event], start: float, end: float) -> None:
    for event in applied:
        spans = executed.setdefault(event.index, [])
        if spans and spans[-1][1] == start:
            spans[-1] = spans[-1][0], end
        else:
            spans.append((start, end))


def _traffic_state(event: Event, at: float) -> tuple[float, float]:
    """Return (speed_factor_at, next_phase_cut_after_at) for an active traffic event."""
    speed_factor = float(event.parameters["speed_factor"])
    stop_go = event.parameters.get("stop_go")
    if not stop_go:
        return speed_factor, event.end
    move_s = float(stop_go["move_s"])
    stop_s = float(stop_go["stop_s"])
    period = move_s + stop_s
    cycle = int((at - event.start) // period)
    move_end = event.start + cycle * period + move_s
    cycle_end = event.start + (cycle + 1) * period
    if cycle_end <= at + 1e-11:
        cycle += 1
        move_end = event.start + cycle * period + move_s
        cycle_end = event.start + (cycle + 1) * period
    if at < move_end - 1e-11:
        return speed_factor, min(event.end, move_end)
    return 0.0, min(event.end, cycle_end)


def drive(start: float, motion: Motion, disturbances: list[Event], executed: Spans) -> list[Phase]:
    cuts = sorted({time for event in disturbances for time in (event.start, event.end) if time > start})
    phases = []
    elapsed = 0.0
    for cut in chain(cuts, [inf]):
        active = [event for event in disturbances if event.active(start)]
        breakdowns = [event for event in active if event.kind == "breakdown"]
        if breakdowns:
            factor, applied = 0, breakdowns
        else:
            factor = min((event.parameters["speed_factor"] for event in active), default=1)
            applied = [event for event in active if event.parameters["speed_factor"] == factor]
        finish = start + (motion.duration - elapsed) / factor if factor else inf
        end = min(finish, cut)
        phases.append(Phase(start, end, motion, elapsed, factor))
        _record_executed(executed, applied, start, end)
        if end == finish:
            break
        elapsed += (end - start) * factor
        start = end
    return phases


def _spatial_jam_spans(path: Path, disturbances: list[Event]) -> dict[int, list[tuple[float, float]]]:
    spans_by_event: dict[int, list[tuple[float, float]]] = {}
    for event in disturbances:
        if event.kind == "traffic" and "road_ids" in event.parameters:
            wanted = set(event.parameters["road_ids"])
            merged: list[tuple[float, float]] = []
            for road_id, s_lo, s_hi in path.road_spans:
                if road_id not in wanted:
                    continue
                if merged and abs(s_lo - merged[-1][1]) <= 1e-6:
                    merged[-1] = (merged[-1][0], s_hi)
                else:
                    merged.append((s_lo, s_hi))
            spans_by_event[event.index] = merged
    return spans_by_event


def _time_to_reach_ds(ds: float, v: float, acc: float, max_dt: float) -> float | None:
    if ds <= 1e-9:
        return 0.0
    disc = v * v + 2.0 * acc * ds
    if disc < 0.0:
        return None
    denom = v + sqrt(disc)
    if denom <= 1e-12:
        return None
    dt = (2.0 * ds) / denom
    if dt <= max_dt + 1e-12:
        return min(max_dt, dt)
    return None


def drive_smooth(start: float, motion: Motion, disturbances: list[Event], executed: Spans) -> list[Segment]:
    """Integrate sim-engine-2 leg motion using piecewise-constant-acceleration segments."""
    length = motion.path.length
    a = motion.accel
    d = motion.decel
    kappa = 0.5 * (1.0 / a + 1.0 / d)
    v_cruise = motion.cruise
    spatial_spans = _spatial_jam_spans(motion.path, disturbances)
    segments: list[Segment] = []
    t = start
    s = 0.0
    v = 0.0

    while length - s > 1e-9 or v > 1e-8:
        rem = max(0.0, length - s)
        time_active = [event for event in disturbances if event.active(t)]
        active = [
            event
            for event in time_active
            if event.index not in spatial_spans
            or any(lo - 1e-6 <= s < hi - 1e-6 for lo, hi in spatial_spans[event.index])
        ]
        breakdowns = [event for event in active if event.kind == "breakdown"]
        cuts = [time for event in disturbances for time in (event.start, event.end) if time > t]

        if breakdowns:
            t_cut = min(cuts)
            if t_cut > t:
                segments.append(Segment(t, t_cut, s, 0.0, 0.0, motion.path))
                _record_executed(executed, breakdowns, t, t_cut)
            t = t_cut
            v = 0.0
            continue

        if active:
            pairs = [(_traffic_state(event, t), event) for event in active]
            factor = min(state[0] for state, _ in pairs)
            applied = [event for state, event in pairs if state[0] == factor]
            cuts.extend(state[1] for state, _ in pairs)
        else:
            factor = 1.0
            applied = []

        t_cut = min(cuts, default=inf)
        dt_cut = t_cut - t
        v_target = v_cruise * factor
        stop_dist = (v * v) / (2.0 * d)
        on_brake_curve = rem <= stop_dist + 1e-9 and v > 1e-8

        acc = 0.0
        dt = 0.0
        snap_v: float | None = None
        snap_stop = False

        if not on_brake_curve and v < v_target - 1e-10:
            v_peak = sqrt((rem + (v * v) / (2.0 * a)) / kappa)
            dt_brake = (v_peak - v) / a
            if dt_brake <= 1e-10:
                on_brake_curve = True
            else:
                dt_target = (v_target - v) / a
                acc = a
                dt = min(dt_cut, dt_target, dt_brake)
                if dt == dt_target:
                    snap_v = v_target
        elif not on_brake_curve and v > v_target + 1e-10:
            dt_target = (v - v_target) / d
            acc = -d
            dt = min(dt_cut, dt_target)
            if dt == dt_target:
                snap_v = v_target
        elif not on_brake_curve:
            if v_target <= 1e-10:
                acc = 0.0
                v = 0.0
                dt = dt_cut
            else:
                cruise_rem = max(0.0, rem - stop_dist)
                dt_brake = cruise_rem / v
                if dt_brake <= 1e-10:
                    on_brake_curve = True
                else:
                    acc = 0.0
                    dt = min(dt_cut, dt_brake)

        if on_brake_curve:
            dt_stop = v / d
            if dt_stop <= 1e-10 and rem <= 1e-9:
                break
            acc = -d
            dt = min(dt_cut, dt_stop)
            if dt == dt_stop:
                snap_v = 0.0
                snap_stop = True

        # Split at entry/exit of any time-active spatial road jam so deceleration & spans are exact.
        snap_s: float | None = None
        if dt > 0.0 and v >= 0.0:
            for event in time_active:
                for lo, hi in spatial_spans.get(event.index, ()):
                    for boundary in (lo, hi):
                        if s + 1e-7 < boundary < length - 1e-9:
                            dt_cross = _time_to_reach_ds(boundary - s, v, acc, dt)
                            if dt_cross is not None and 1e-11 < dt_cross < dt - 1e-11:
                                dt = dt_cross
                                snap_v = None
                                snap_stop = False
                                snap_s = boundary

        if dt <= 0.0:
            break
        end = t + dt
        if end <= t:
            if snap_stop:
                break
            t = t_cut if t_cut > t else t + 1e-10
            continue

        segments.append(Segment(t, end, s, v, acc, motion.path))
        _record_executed(executed, applied, t, end)
        s = min(length, s + v * dt + 0.5 * acc * dt * dt) if snap_s is None else snap_s
        v = max(0.0, v + acc * dt) if snap_v is None else snap_v
        if snap_stop and abs(length - s) <= 1e-7:
            s = length
        t = end

    return segments


def segment_reach_time(segments: list[Segment], distance: float, *, departing: bool = False) -> float:
    """Return the model time when piecewise segments reach distance along the leg."""
    ordered = reversed(segments) if departing else segments
    for seg in ordered:
        s0 = seg.s0
        s1, _ = seg.state(seg.end)
        if departing and s1 <= s0 + 1e-12:
            continue
        if s0 - 1e-9 <= distance <= s1 + 1e-9:
            ds = max(0.0, min(s1 - s0, distance - s0))
            if ds == 0.0:
                return seg.start
            if s1 <= s0 + 1e-12:
                return seg.start
            disc = max(0.0, seg.v0 * seg.v0 + 2.0 * seg.acc * ds)
            denom = seg.v0 + sqrt(disc)
            dt = 0.0 if denom == 0.0 else min(seg.end - seg.start, 2.0 * ds / denom)
            return seg.start + dt
    return segments[-1].end


def _split_pauses(
    raw_spans: list[tuple[float, float]], pauses: list[tuple[float, float]]
) -> list[tuple[float, float]]:
    spans = []
    for start, end in raw_spans:
        # A pause on the planned line takes time without adding any distance.
        for paused_at, resumed_at in pauses:
            if resumed_at <= start:
                continue
            if end <= paused_at:
                break
            if start < paused_at:
                spans.append((start, paused_at))
            start = resumed_at
        if start < end:
            spans.append((start, end))
    return spans


def segment_deviation_times(
    segments: list[Segment], planned: Path, distances: list[tuple[float, float]]
) -> list[tuple[float, float]]:
    """Compute off-plan time spans for sim-engine-2 segments, splitting on planned-line pauses."""
    pauses = [
        (seg.start, seg.end)
        for seg in segments
        if seg.v0 == 0.0 and seg.acc == 0.0 and planned.on_line(seg.fix(seg.start)[0])
    ]
    raw_spans = [
        (segment_reach_time(segments, d_start, departing=True), segment_reach_time(segments, d_end))
        for d_start, d_end in distances
    ]
    return _split_pauses(raw_spans, pauses)


def real_time(phases: list[Phase], elapsed: float, *, departing: bool = False) -> float:
    # A stop can span many real seconds at the same position on the route.
    for phase in reversed(phases) if departing else phases:
        limit = phase.elapsed + (phase.end - phase.start) * phase.factor
        if phase.factor and phase.elapsed - 1e-9 <= elapsed <= limit + 1e-9:
            return min(phase.end, phase.start + max(0, elapsed - phase.elapsed) / phase.factor)
    return phases[-1].end


def deviation_times(phases: list[Phase], planned: Path, distances: list[tuple[float, float]]) -> list[tuple[float, float]]:
    motion = phases[0].motion
    pauses = [(phase.start, phase.end) for phase in phases
              if not phase.factor and planned.on_line(phase.fix(phase.start)[0])]
    raw_spans = [
        (real_time(phases, motion.reaches(distance_start), departing=True), real_time(phases, motion.reaches(distance_end)))
        for distance_start, distance_end in distances
    ]
    return _split_pauses(raw_spans, pauses)


def alternative(
    planned: Path, actual_raw: Path, kind: str, *, allow_mid_leg: bool = False
) -> tuple[Path, list[tuple[float, float]]]:
    start_node = actual_raw.nodes.get(0)
    end_node = actual_raw.nodes.get(actual_raw.length)
    if not allow_mid_leg:
        if start_node != planned.nodes.get(0) or end_node != planned.nodes.get(planned.length):
            raise ValueError("A route alternative must connect the same road nodes at adjacent stops")
        actual = actual_raw
    elif start_node == planned.nodes.get(0) and end_node == planned.nodes.get(planned.length):
        actual = actual_raw
    else:
        d_fork = next((d for d, n in sorted(planned.nodes.items()) if n == start_node), None)
        d_rejoin = next(
            (d for d, n in sorted(planned.nodes.items()) if n == end_node and d_fork is not None and d > d_fork),
            None,
        )
        if d_fork is None or d_rejoin is None:
            raise ValueError("A route alternative must connect the same road nodes at adjacent stops")
        pts: list[list[float]] = []
        spans: list[tuple[str, float, float]] = []
        cursor = 0.0
        if d_fork > TRACE_EPSILON_M:
            pre = planned.between(0, d_fork)
            pts.extend(pre.points)
            spans.extend(pre.road_spans)
            cursor = pre.length
        pts.extend(actual_raw.points if not pts else actual_raw.points[1:])
        spans.extend((rid, s + cursor, e + cursor) for rid, s, e in actual_raw.road_spans)
        cursor += actual_raw.length
        if planned.length - d_rejoin > TRACE_EPSILON_M:
            suf = planned.between(d_rejoin, planned.length)
            pts.extend(suf.points[1:])
            spans.extend((rid, s + cursor, e + cursor) for rid, s, e in suf.road_spans)
        pts = vertices(pts)
        nodes = {}
        if 0 in planned.nodes:
            nodes[0] = planned.nodes[0]
        if planned.length in planned.nodes:
            nodes[len(pts) - 1] = planned.nodes[planned.length]
        actual = Path(pts, nodes, spans, geodesic=planned.geodesic)
    if kind == "shortcut" and planned.length - actual.length <= TRACE_EPSILON_M:
        raise ValueError("A shortcut must be shorter than the planned leg")
    return actual, actual.off_plan(planned)


def _resolve_placements(plan: JsonObject, config_events: list[Event]) -> dict[int, JsonObject]:
    trip = plan["trip_id"]
    stop_indices_by_id: dict[str, list[int]] = {}
    for idx, stop in enumerate(plan["stops"]):
        stop_indices_by_id.setdefault(stop["stop_id"], []).append(idx)
    resolved: dict[int, JsonObject] = {}
    for event in config_events:
        if event.kind != "stop_placement":
            continue
        items = event.parameters.get("placements", [event.parameters])
        for item in items:
            if "trip_id" in item and item["trip_id"] != trip:
                continue
            stop_id = item["stop_id"]
            if "stop_index" in item:
                idx = item["stop_index"]
                if idx < len(plan["stops"]) and plan["stops"][idx]["stop_id"] == stop_id:
                    resolved[idx] = item
                elif "trip_id" in item:
                    raise ValueError(f"stop_placement stop_index={idx} does not match {stop_id} in trip {trip}")
            else:
                for idx in stop_indices_by_id.get(stop_id, []):
                    resolved[idx] = item
    return resolved


def _resolve_motion_profile(config_events: list[Event]) -> MotionProfile:
    accel = 1.0
    decel = 1.0
    max_speed = float(MAX_SPEED_M_S)
    for event in config_events:
        if event.kind != "motion_profile":
            continue
        params = event.parameters
        accel = params.get("acceleration_m_s2", accel)
        decel = params.get("deceleration_m_s2", decel)
        max_speed = params.get("max_speed_m_s", max_speed)
    return MotionProfile(accel, decel, max_speed)


def _leg_alternative(path, stop_distances, roads, event, *, is_v2):
    first = event.parameters["leg_index"]
    last = event.parameters.get("end_leg_index", first)
    if last + 1 >= len(stop_distances):
        raise ValueError("Invalid leg_index for a route alternative")
    planned = path.between(stop_distances[first], stop_distances[last + 1])
    raw = road_path(roads, event.parameters["road_ids"], geodesic=is_v2)
    actual, divergent = alternative(planned, raw, event.kind, allow_mid_leg=is_v2)
    return planned, actual, divergent, last


def trip_route_choices(request: JsonObject) -> dict[str, list[list[list[float]]]]:
    """Return configured road itineraries, without execution times or ground truth."""
    config = request["config"]
    if not any(event["kind"] in ROUTE_KINDS for event in config["scenario"]):
        return {}
    is_v2 = config["inputs"]["simulator"] == ENGINE_V2
    epoch = datetime.fromisoformat(config["model_start_at"])
    roads = road_index(request["cartography"])
    assignment = {plan["trip_id"]: f"bus-{index % config['vehicle_count'] + 1:02d}"
                  for index, plan in enumerate(request["plans"])}
    scenarios = read_events(config["scenario"], set(assignment.values()), assignment,
                            lambda value: (datetime.fromisoformat(value) - epoch).total_seconds(),
                            allow_v2=is_v2, valid_roads=set(roads))
    choices = {}
    for plan in request["plans"]:
        trip = plan["trip_id"]
        local = [event for event in scenarios[assignment[trip]] if event.parameters.get("trip_id", trip) == trip]
        alternatives = [event for event in local if event.kind in ROUTE_KINDS]
        if not alternatives:
            continue
        path = road_path(roads, plan["road_ids"], geodesic=is_v2)
        stops, _ = project_stops_to_path(path, plan["stops"], placements=_resolve_placements(plan, scenarios["*"] + local))
        routes = []
        for event in alternatives:
            _, actual, _, last = _leg_alternative(path, stops, roads, event, is_v2=is_v2)
            start, end = stops[event.parameters["leg_index"]], stops[last + 1]
            prefix = [point for point, distance in zip(path.points, path.distances) if distance < start]
            suffix = [point for point, distance in zip(path.points, path.distances) if distance > end]
            coordinates = vertices(prefix + actual.points + suffix)
            if coordinates not in routes:
                routes.append(coordinates)
        choices[trip] = routes
    return choices


def run_trip(
    plan: JsonObject, path: Path, stops: list[tuple[float, float]], roads: dict[str, JsonObject],
    events: list[Event], ready: float, config_events: list[Event] | None = None, *, is_v2: bool = False,
) -> tuple[list[Phase | Segment], set[float], Spans]:
    resolved_configs = config_events or []
    placements = _resolve_placements(plan, resolved_configs)
    profile = _resolve_motion_profile(resolved_configs) if is_v2 else None
    stop_distances, _ = project_stops_to_path(path, plan["stops"], placements=placements)
    legs = [path.between(start, end) for start, end in zip(stop_distances, stop_distances[1:])]
    alternatives = {}
    for event in events:
        if event.kind in ROUTE_KINDS:
            try:
                alternatives[event.index] = _leg_alternative(path, stop_distances, roads, event, is_v2=is_v2)
            except ValueError as error:
                raise ValueError(f"{error} in trip {plan['trip_id']}") from error

    pass_throughs: dict[int, Event] = {}
    for event in events:
        if event.kind == "stop_pass_through":
            stop_idx = event.parameters["stop_index"]
            if not (1 <= stop_idx <= len(plan["stops"]) - 2):
                raise ValueError(f"stop_pass_through stop_index={stop_idx} must be an intermediate stop for trip {plan['trip_id']}")
            pass_throughs[stop_idx] = event

    planned_start = stops[0][0]
    offset = next((event for event in events if event.kind == "departure_offset" and event.active(planned_start)), None)
    arrival = max(ready, planned_start + (offset.parameters["seconds"] if offset else 0))
    executed: Spans = {}
    if offset and arrival != max(ready, planned_start):
        executed[offset.index] = [(arrival, arrival)]
    disturbances = [event for event in events if event.kind in MOTION_KINDS]
    breakdowns = sorted((event for event in disturbances if event.kind == "breakdown"), key=lambda event: event.start)
    phases: list[Phase | Segment] = []
    vertices_at = set()
    index = 0
    while index < len(legs):
        planned_arrival, planned_departure = stops[index]
        departure = arrival + (planned_departure - planned_arrival)
        moving_from = departure
        for breakdown in breakdowns:
            if breakdown.active(moving_from):
                moving_from = breakdown.end
        change = next((event for event in events if event.index in alternatives
                       and event.parameters["leg_index"] == index and event.active(moving_from)), None)
        if change:
            planned, actual, divergent, end_leg = alternatives[change.index]
            end_stop = end_leg + 1
            passed_stops = []
        else:
            end_stop = index + 1
            passed_stops = []
            while end_stop in pass_throughs and pass_throughs[end_stop].active(stops[end_stop][0]):
                passed_stops.append((end_stop, pass_throughs[end_stop]))
                end_stop += 1
            planned = legs[index] if end_stop == index + 1 else path.between(stop_distances[index], stop_distances[end_stop])
            actual, divergent = planned, None
        motion = Motion.for_leg(actual, planned, stops[end_stop][0] - planned_departure, profile=profile)
        if is_v2:
            if departure > arrival:
                phases.append(Segment(arrival, departure, 0.0, 0.0, 0.0, actual))
            moving_v2 = drive_smooth(departure, motion, disturbances, executed)
            phases.extend(moving_v2)
            arrival = moving_v2[-1].end
            reach = lambda dist: segment_reach_time(moving_v2, dist)
            deviations = lambda: segment_deviation_times(moving_v2, planned, divergent)
        else:
            phases.append(Phase(arrival, departure, motion, 0, 0))
            moving_v1 = drive(departure, motion, disturbances, executed)
            phases.extend(moving_v1)
            arrival = moving_v1[-1].end
            reach = lambda dist: real_time(moving_v1, motion.reaches(dist))
            deviations = lambda: deviation_times(moving_v1, planned, divergent)
        vertices_at.update(reach(distance) for distance in actual.distances[1:-1])
        for stop_idx, pass_ev in passed_stops:
            t_pass = reach(stop_distances[stop_idx] - stop_distances[index])
            executed[pass_ev.index] = [(t_pass, t_pass)]
            vertices_at.add(t_pass)
        if divergent:
            spans = deviations()
            executed[change.index] = spans
            vertices_at.update(time for span in spans for time in span)
        elif change and change.kind == "shortcut":
            executed[change.index] = [(moving_from, arrival)]
        index = end_stop

    dwell = stops[-1][1] - stops[-1][0]
    if is_v2:
        if dwell > 0 or not phases:
            phases.append(Segment(arrival, arrival + dwell, motion.path.length, 0.0, 0.0, motion.path))
    else:
        phases.append(Phase(arrival, arrival + dwell, motion, motion.duration, 0))
    return phases, vertices_at, executed


def _connected_terminus(roads: dict[str, JsonObject], end_node: str, next_start_node: str, *, allow_turnaround: bool) -> bool:
    if end_node == next_start_node:
        return True
    if not allow_turnaround:
        return False
    for road in roads.values():
        if road["from_node"] == end_node and road["to_node"] == next_start_node:
            coords = road["coordinates"]
            if sum(hypot(*vector(a, b)) for a, b in zip(coords, coords[1:])) <= TURNAROUND_GAP_M:
                return True
    return False


def run(request: JsonObject, *, on_trip: Callable[[int, int], None] | None = None) -> JsonObject:
    cartography, config = request["cartography"], request["config"]
    sim_revision = config["inputs"]["simulator"]
    if config["inputs"]["cartography"] != cartography["revision"] or sim_revision not in SUPPORTED_REVISIONS:
        raise ValueError(f"Input versions must match cartography.revision and simulator in {sorted(SUPPORTED_REVISIONS)}")
    is_v2 = sim_revision == ENGINE_V2
    step = round(number(config, "sample_interval_s", 0) * MICROSECONDS)
    if step == 0:
        raise ValueError("sample_interval_s must be at least one microsecond after rounding")
    sample_interval_s = config["sample_interval_s"]
    epoch = datetime.fromisoformat(config["model_start_at"].upper()).astimezone(UTC)
    vehicle_count, seed = int(config["vehicle_count"]), int(config["seed"])
    if vehicle_count > len(request["plans"]):
        raise ValueError("The simulation requires at least one plan per vehicle")

    def seconds(time: str) -> float:
        return (datetime.fromisoformat(time.upper()) - epoch).total_seconds()

    def stamp(time: float) -> str:
        return (epoch + timedelta(seconds=time)).isoformat().replace("+00:00", "Z")

    roads = road_index(cartography)
    assignment = {}
    vehicles: dict[str, list[tuple[JsonObject, Path, list[tuple[float, float]]]]] = {}
    for index, plan in enumerate(request["plans"]):
        trip = plan["trip_id"]
        if trip in assignment or plan["city_id"] != cartography["city_id"]:
            raise ValueError(f"Duplicate trip_id or wrong city_id for trip {trip}")
        path = road_path(roads, plan["road_ids"], geodesic=is_v2)
        if path.points != vertices(plan["coordinates"]):
            raise ValueError(f"Trip {trip} coordinates must follow its directed road_ids")
        stops = [(seconds(stop["arrival_at"]), seconds(stop["departure_at"])) for stop in plan["stops"]]
        times = [time for stop in stops for time in stop]
        if times != sorted(times):
            raise ValueError(f"Trip {trip} stop times are out of order")
        vehicle = f"bus-{index % vehicle_count + 1:02d}"
        assignment[trip] = vehicle
        vehicles.setdefault(vehicle, []).append((plan, path, stops))
    scenarios = read_events(config["scenario"], set(vehicles), assignment, seconds, allow_v2=is_v2, valid_roads=set(roads))

    ground_truth = []
    packets = []
    global_configs = [event for event in scenarios.get("*", []) if event.kind in CONFIG_KINDS]
    global_traffic = [event for event in scenarios.get("*", []) if event.kind == "traffic"]
    for vehicle, trips in vehicles.items():
        trips.sort(key=lambda trip: trip[2][0][0])
        ready, last_sample_us = 0.0, None
        previous = None
        applied_outliers: set[int] = set()
        drift_states: dict[int, tuple[float, float, float]] = {}
        next_transmission_at, flush_step_s = float("-inf"), 0.0
        for plan, path, stops in trips:
            trip = plan["trip_id"]
            if previous:
                end_node, planned_end = previous
                if stops[0][0] < planned_end or not _connected_terminus(
                    roads, end_node, path.nodes[0], allow_turnaround=is_v2
                ):
                    raise ValueError(f"Trip {trip} overlaps the schedule or starts away from the previous terminus")
            previous = path.nodes[path.length], stops[-1][1]
            vehicle_events = [event for event in scenarios[vehicle] if event.parameters.get("trip_id", trip) == trip]
            events = [event for event in vehicle_events if event.kind not in CONFIG_KINDS] + [
                event for event in global_traffic if event.parameters.get("trip_id", trip) == trip
            ]
            config_events = global_configs + [event for event in vehicle_events if event.kind in CONFIG_KINDS]
            profiles = (
                sorted((e for e in global_configs if e.kind == "telemetry_profile"), key=lambda e: e.index)
                + sorted((e for e in vehicle_events if e.kind == "telemetry_profile" and "trip_id" not in e.parameters), key=lambda e: e.index)
                + sorted((e for e in vehicle_events if e.kind == "telemetry_profile" and "trip_id" in e.parameters), key=lambda e: e.index)
            )
            phases, marks, executed = run_trip(plan, path, stops, roads, events, ready, config_events, is_v2=is_v2)
            ready = phases[-1].end
            starts = [phase.start for phase in phases]

            def fix(at: float) -> Fix:
                return phases[max(0, bisect_right(starts, at) - 1)].fix(at)

            ticks, last_sample_us = sample_ticks(
                starts, phases, ready, step, sample_interval_s, profiles, last_sample_us, is_v2=is_v2,
            )
            marks.update(starts)
            marks.update(at for _, at in ticks)
            marks.add(ready)
            positions = {
                stamp(at): [round(value, 8) for value in fix(at)[0]]
                for at in sorted(marks)
            }
            effects = {}
            ctx = TelemetryContext(
                sample_interval_s=sample_interval_s,
                profiles=profiles,
                drift_states=drift_states,
                next_transmission_at=next_transmission_at, flush_step_s=flush_step_s,
            ) if is_v2 else None
            samples = ((tick, at, fix(at)) for tick, at in ticks)
            observations = measure(samples, events, effects, applied_outliers, seed, vehicle, trip, stamp, context=ctx)
            packets.extend(deliver(observations, events, effects, stamp, context=ctx))
            if ctx is not None:
                next_transmission_at, flush_step_s = ctx.next_transmission_at, ctx.flush_step_s
                actual_events = sorted(
                    [
                        (start, end, event.index, event, event.parameters)
                        for event in events
                        for start, end in executed.get(event.index, [])
                    ]
                    + [
                        (start, end, event.index, event, event.parameters | {"observation_ids": obs_ids})
                        for event in events
                        for start, end, _, obs_ids in ctx.spans.get(event.index, [])
                    ],
                    key=lambda item: (item[0], item[1], item[2]),
                )
            else:
                executed.update({index: [interval] for index, interval in effects.items()})
                actual_events = sorted(
                    (start, end, event.index, event, event.parameters)
                    for event in events
                    for start, end in executed.get(event.index, [])
                )
            ground_truth.append({
                "trip_id": trip,
                "positions": [{"model_at": at, "position": position} for at, position in positions.items()],
                "executed_events": [
                    {"vehicle_id": vehicle, "kind": event.kind, "start_at": stamp(start), "end_at": stamp(end)}
                    | ({"parameters": params} if params else {})
                    for start, end, _, event, params in actual_events
                ],
            })
            if on_trip is not None:
                on_trip(len(ground_truth), len(packets))
    packets.sort(key=lambda packet: packet[0])
    return {"mode": "computed", "deliveries": [packet for _, packet in packets], "ground_truth": ground_truth}
