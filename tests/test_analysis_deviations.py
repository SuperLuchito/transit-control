import json
import unittest
from copy import deepcopy
from datetime import UTC, datetime, timedelta
from pathlib import Path

from jsonschema import ValidationError
from pyproj import Geod

from backend.analysis.deviations import _corridor_state, detect_route_deviations
from contracts.fixtures import analysis_input, example
from tests.test_foundation import check_schema

ROOT = Path(__file__).resolve().parents[1]
GEOD = Geod(ellps="WGS84")


def saved(path):
    return json.loads((ROOT / path).read_text(encoding="utf-8"))


def at(seconds):
    return (datetime(2026, 11, 28, 8, tzinfo=UTC) + timedelta(seconds=seconds)).isoformat()


def point(seconds, offset_m, accuracy=5):
    lon, lat, _ = GEOD.fwd(0, 0, 90, 4 * seconds)
    position = list(GEOD.fwd(lon, lat, 0, offset_m)[:2])
    return {
        "observation_id": f"gps-{seconds}",
        "trip_id": "detector-demo",
        "vehicle_id": "bus-01",
        "measured_at": at(seconds),
        "position": position,
        "accuracy_m": accuracy,
        "speed_kmh": None,
        "heading_deg": None,
    }


def trip(*points):
    data = saved("backend/analysis/examples/observed-detour.json")
    data["observations"] = [point(*values) for values in points]
    return data


class RouteDeviationTest(unittest.TestCase):
    def test_saved_detour_matches_independent_qa_expectation(self):
        expected = saved("validation/scenarios/observed-detour.json")
        request = saved(expected["input"])
        before = deepcopy(request)
        result = detect_route_deviations(request, **expected["settings"])
        self.assertEqual(request, before)
        self.assertEqual(result["mode"], "computed")
        self.assertEqual(result, detect_route_deviations(request, **result["settings"]))
        self.assertEqual(result["settings"]["exit_distance_m"], 150)
        self.assertEqual(result["gps_method_revision"], "gps-quality-1")
        self.assertEqual(len(result["events"]), expected["event_count"])
        self.assertEqual(result["diagnostics"], {"candidates": [], "uncertain_points": {}})
        event = result["events"][0]
        check_schema("DetectedEvent", event)
        for key, value in expected["event"].items():
            if key == "max_distance_m":
                self.assertAlmostEqual(event[key], value, delta=expected["distance_tolerance_m"])
            else:
                self.assertEqual(event[key], value, key)
        for row in result["processed"]:
            check_schema("ProcessedObservation", row)

        points = request["observations"]
        repeated = [{"observation": p, "received_at": at(i + 100)} for i, p in
                    enumerate([*reversed(points), points[1]])]
        with_delivery_changes = analysis_input(request["plan"], repeated)
        with_delivery_changes["observations"][0]["measured_at"] = "2026-11-28T13:00:40+05:00"
        self.assertEqual(result["events"], detect_route_deviations(
            with_delivery_changes, **expected["settings"],
        )["events"])

    def test_straight_track_isolated_jump_and_single_plausible_exit(self):
        for offset in (0, 180, 1000):
            with self.subTest(offset=offset):
                result = detect_route_deviations(trip((0, 0), (10, offset), (20, 0), (30, 0)))
                self.assertEqual(result["events"], [])
                if offset == 1000:
                    self.assertEqual(result["excluded"], {"gps-10": "isolated_jump"})
                elif offset == 180:
                    self.assertEqual(result["diagnostics"]["candidates"][0]["reason"],
                                     "insufficient_outside_evidence")

    def test_separate_detours_after_confirmed_return(self):
        result = detect_route_deviations(trip(
            (0, 0), (10, 180), (20, 182), (30, 0), (40, 0),
            (50, 180), (60, 180), (70, 0), (80, 0),
        ))
        events = result["events"]
        self.assertEqual([(e["start_at"], e["end_at"], e["route_part_id"]) for e in events],
                         [(at(10), at(30), "straight-west"), (at(50), at(70), "straight-east")])
        self.assertEqual(len({event["event_id"] for event in events}), 2)

    def test_exact_metric_threshold_hysteresis_and_confirmation_time(self):
        self.assertEqual([_corridor_state(d, 0, 150, 150) for d in (149, 150, 151)],
                         ["inside", "inside", "outside"])
        track = trip((0, 0), (10, 156, 1), (20, 156, 1), (30, 160, 15), (40, 156, 1), (50, 0), (60, 0))
        event, = detect_route_deviations(track, return_distance_m=140)["events"]
        self.assertEqual((event["start_at"], event["end_at"]), (at(10), at(50)))
        self.assertAlmostEqual(event["max_distance_m"], 160, delta=0.01)
        self.assertIn("gps-30", event["evidence_ids"])
        self.assertEqual(
            detect_route_deviations(trip((0, 0), (10, 180), (19, 180), (29, 0), (39, 0)))["events"],
            [],
        )

    def test_same_time_cannot_confirm_exit_or_return(self):
        for offsets in ((0, 180, 0, 0), (0, 180, 180, 0)):
            with self.subTest(offsets=offsets):
                request = trip(*[(10 * i, offset) for i, offset in enumerate(offsets)])
                observations = request["observations"]
                fix = observations[1] if offsets[2] == 0 else observations[-1]
                observations.extend((fix, fix | {"observation_id": "same-time"}))
                self.assertEqual(detect_route_deviations(request)["events"], [])

    def test_short_uncertainty_at_corridor_edges_preserves_observed_exit_and_return(self):
        result = detect_route_deviations(trip(
            (0, 120), (5, 149), (10, 177), (20, 181),
            (25, 151), (30, 120), (35, 110),
        ))
        event, = result["events"]
        self.assertEqual((event["start_at"], event["end_at"]), (at(10), at(30)))
        self.assertEqual(event["evidence_ids"], ["gps-10", "gps-20", "gps-30", "gps-35"])
        self.assertEqual(set(result["diagnostics"]["uncertain_points"]), {"gps-5", "gps-25"})
        self.assertEqual(detect_route_deviations(trip(
            (0, 120), (10, 149), (20, 151), (30, 177),
            (40, 181), (50, 120), (55, 110),
        ))["events"], [])

    def test_biased_or_inaccurate_tracks_retain_independent_diagnostics(self):
        cases = [
            (trip((0, 0), (10, 400), (20, 400), (30, 0), (40, 0)), "implausible_transition"),
            (trip((0, 0), (10, 180, 70), (20, 180, 70), (30, 0), (40, 0)),
             "accuracy_overlaps_corridor"),
            (trip((0, 0), (10, 180, None), (20, 180, None), (30, 0), (40, 0)),
             "accuracy_unreported"),
            (trip((10, 180), (20, 180), (30, 0), (40, 0)), "entry_unobserved"),
        ]
        for request, reason in cases:
            with self.subTest(reason=reason):
                original = deepcopy(request)
                result = detect_route_deviations(request)
                self.assertEqual(result["events"], [])
                self.assertEqual(result["excluded"], {})
                self.assertEqual(request, original)
                reasons = [c["reason"] for c in result["diagnostics"]["candidates"]]
                reasons += list(result["diagnostics"]["uncertain_points"].values())
                self.assertIn(reason, reasons)

    def test_short_gap_interpolation_cannot_create_evidence(self):
        request = trip((0, 0), (10, 180), (20, 180), (30, 0), (50, 0))
        result = detect_route_deviations(request)
        self.assertEqual([g["quality"] for g in result["gaps"]], ["estimated"])
        self.assertEqual(result["events"][0]["evidence_ids"], ["gps-10", "gps-20", "gps-30", "gps-50"])
        self.assertEqual(result["events"][0]["end_at"], at(30))
        one_return = detect_route_deviations(trip((0, 0), (10, 180), (20, 180), (40, 0)))
        self.assertEqual(one_return["gaps"][0]["quality"], "estimated")
        self.assertEqual(one_return["events"], [])

    def test_unknown_gap_and_truncated_episode_dont_invent_a_return(self):
        expectation = saved("validation/scenarios/observed-detour.json")
        hidden_case = expectation["hidden_case"]
        request = saved(expectation["input"])
        request["observations"] = [
            point for point in request["observations"]
            if point["observation_id"] in hidden_case["visible_ids"]
        ]
        hidden = detect_route_deviations(request, **expectation["settings"])
        self.assertEqual(len(hidden["events"]), hidden_case["event_count"])
        gap, = hidden["gaps"]
        self.assertEqual([gap["start_at"], gap["end_at"]], hidden_case["gap"])
        self.assertEqual(gap["quality"], "unknown")
        self.assertLess(gap["start_at"], expectation["event"]["start_at"])
        self.assertGreater(gap["end_at"], expectation["event"]["end_at"])

        for tail, reason in [((), "return_unobserved"), (((60, 0), (70, 0)), "long_gap")]:
            with self.subTest(reason=reason):
                result = detect_route_deviations(trip((0, 0), (10, 180), (20, 180), *tail))
                self.assertEqual(result["events"], [])
                self.assertEqual(result["diagnostics"]["candidates"], [{
                    "reason": reason, "start_at": at(10), "end_at": None,
                    "last_outside_at": at(20), "entry_observed": True, "outside_confirmed": True,
                    "evidence_ids": ["gps-10", "gps-20"],
                }])

    def test_shape_reference_when_no_one_to_one_road_mapping_exists(self):
        request = trip((0, 0), (10, 180), (20, 180), (30, 0), (40, 0))
        request["plan"]["road_ids"].append("extra")
        event, = detect_route_deviations(request)["events"]
        self.assertEqual(event["route_part_id"], "shape-segment:0")
        check_schema("DetectedEvent", event)

    def test_validation_and_fixture_boundary(self):
        with self.assertRaises(ValueError):
            detect_route_deviations(trip(), min_return_points=1)
        with self.assertRaises(ValueError):
            detect_route_deviations(trip(), return_distance_m=151)
        with self.assertRaises(ValidationError):
            detect_route_deviations(trip() | {"ground_truth": example("ground-truth")})
