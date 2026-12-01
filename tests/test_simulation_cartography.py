import json
import subprocess
import sys
import unittest
from copy import deepcopy
from pathlib import Path
from tempfile import TemporaryDirectory

from backend.simulation import simulate
from data.simulation.osm_roads import cartography, extract_buildings, parse_height_m
from tests.test_foundation import ROOT, check_schema

DATA = ROOT / "data/simulation"
DEMO_INPUT = DATA / "surgut-demo-input.json"
CARTOGRAPHY_FILE = DATA / "surgut-cartography.json"
REPORT_FILE = DATA / "surgut-cartography-report.json"

SAMPLE_OSM_XML = """\
<osm version="0.6">
  <!-- Road edge nodes -->
  <node id="1" lon="73.4000" lat="61.2520"/>
  <node id="2" lon="73.4010" lat="61.2520"/>

  <!-- Building 1: explicit height in feet -->
  <node id="10" lon="73.4001" lat="61.2521"/>
  <node id="11" lon="73.4003" lat="61.2521"/>
  <node id="12" lon="73.4003" lat="61.2523"/>
  <node id="13" lon="73.4001" lat="61.2523"/>

  <!-- Building 2: building:levels only (4 * 3.0 = 12.0) -->
  <node id="20" lon="73.4004" lat="61.2521"/>
  <node id="21" lon="73.4006" lat="61.2521"/>
  <node id="22" lon="73.4006" lat="61.2523"/>
  <node id="23" lon="73.4004" lat="61.2523"/>

  <!-- Building 3: neither height nor building:levels -->
  <node id="30" lon="73.4007" lat="61.2521"/>
  <node id="31" lon="73.4009" lat="61.2521"/>
  <node id="32" lon="73.4009" lat="61.2523"/>
  <node id="33" lon="73.4007" lat="61.2523"/>

  <!-- Building 4: unclosed building way (must be skipped & reported) -->
  <node id="40" lon="73.4011" lat="61.2521"/>
  <node id="41" lon="73.4013" lat="61.2521"/>
  <node id="42" lon="73.4013" lat="61.2523"/>
  <node id="43" lon="73.4011" lat="61.2523"/>

  <!-- Building 5: multipolygon outer (split across 2 ways) + inner courtyard hole -->
  <node id="50" lon="73.4020" lat="61.2520"/>
  <node id="51" lon="73.4025" lat="61.2520"/>
  <node id="52" lon="73.4025" lat="61.2525"/>
  <node id="53" lon="73.4020" lat="61.2525"/>
  <node id="60" lon="73.4021" lat="61.2521"/>
  <node id="61" lon="73.4024" lat="61.2521"/>
  <node id="62" lon="73.4024" lat="61.2524"/>
  <node id="63" lon="73.4021" lat="61.2524"/>

  <way id="100">
    <nd ref="1"/><nd ref="2"/>
    <tag k="highway" v="residential"/>
  </way>

  <way id="101">
    <nd ref="10"/><nd ref="11"/><nd ref="12"/><nd ref="13"/><nd ref="10"/>
    <tag k="building" v="office"/>
    <tag k="height" v="30 ft"/>
  </way>

  <way id="102">
    <nd ref="20"/><nd ref="21"/><nd ref="22"/><nd ref="23"/><nd ref="20"/>
    <tag k="building" v="apartments"/>
    <tag k="building:levels" v="4"/>
  </way>

  <way id="103">
    <nd ref="30"/><nd ref="31"/><nd ref="32"/><nd ref="33"/><nd ref="30"/>
    <tag k="building" v="yes"/>
  </way>

  <way id="104">
    <nd ref="40"/><nd ref="41"/><nd ref="42"/><nd ref="43"/>
    <tag k="building" v="retail"/>
    <tag k="height" v="8 м"/>
  </way>

  <way id="105">
    <nd ref="50"/><nd ref="51"/><nd ref="52"/>
  </way>
  <way id="106">
    <nd ref="52"/><nd ref="53"/><nd ref="50"/>
  </way>
  <way id="107">
    <nd ref="60"/><nd ref="61"/><nd ref="62"/><nd ref="63"/><nd ref="60"/>
  </way>

  <relation id="201">
    <member type="way" ref="105" role="outer"/>
    <member type="way" ref="106" role="outer"/>
    <member type="way" ref="107" role="inner"/>
    <tag k="type" v="multipolygon"/>
    <tag k="building" v="school"/>
    <tag k="height" v="11,5 м"/>
  </relation>
</osm>
"""


class OsmBuildingsXmlTest(unittest.TestCase):
    def test_osmium_is_not_imported_for_xml_extraction(self):
        self.assertNotIn("osmium", sys.modules)

    def test_height_parsing_supports_units_and_rejects_invalid(self):
        self.assertEqual(parse_height_m("14.5"), 14.5)
        self.assertEqual(parse_height_m("12,5 м"), 12.5)
        self.assertEqual(parse_height_m("9 m"), 9.0)
        self.assertEqual(parse_height_m("30 ft"), 9.144)
        for bad in ("0", "-4", "nan", "inf", "#6E6E6E", "unknown", ""):
            self.assertIsNone(parse_height_m(bad), bad)

    def test_xml_extraction_covers_heights_levels_unclosed_and_multipolygon_holes(self):
        with TemporaryDirectory() as directory:
            source = Path(directory) / "sample.osm"
            source.write_text(SAMPLE_OSM_XML, encoding="utf-8")

            # Legacy cartography() call preserves buildings=[] by default.
            legacy = cartography(source, "surgut", "rev-1", ["100:1:2"])
            check_schema("Cartography", legacy)
            self.assertEqual(legacy["buildings"], [])

            audit: dict = {}
            full = cartography(source, "surgut", "rev-1", ["100:1:2"], include_buildings=True, audit=audit)
            check_schema("Cartography", full)
            self.assertEqual(full, cartography(source, "surgut", "rev-1", ["100:1:2"], include_buildings=True))

            by_id = {b["building_id"]: b for b in full["buildings"]}
            self.assertEqual(
                set(by_id),
                {"osm:way:101", "osm:way:102", "osm:way:103", "osm:relation:201:outer:0"},
            )
            self.assertEqual(by_id["osm:way:101"]["height_m"], 9.144)
            self.assertEqual(by_id["osm:way:102"]["height_m"], 12.0)
            self.assertIsNone(by_id["osm:way:103"]["height_m"])
            self.assertEqual(by_id["osm:relation:201:outer:0"]["height_m"], 11.5)

            for building in full["buildings"]:
                outline = building["outline"]
                self.assertGreaterEqual(len(outline), 4)
                self.assertEqual(outline[0], outline[-1])

            self.assertEqual(audit["building_count"], 4)
            self.assertEqual(
                audit["height_sources"],
                {"tag:height": 2, "estimated:building:levels": 1, "null": 1},
            )
            self.assertEqual(audit["skipped_unclosed_ways_count"], 1)
            self.assertEqual([item["way_id"] for item in audit["skipped_unclosed_ways"]], ["104"])
            self.assertEqual(audit["multipolygon_inner_rings_omitted_count"], 1)
            self.assertEqual(audit["multipolygon_inner_rings_omitted"][0]["relation_id"], "201")
            self.assertEqual(audit["multipolygon_inner_rings_omitted"][0]["inner_way_ids"], ["107"])

            # Disabling level estimation yields height_m: null for levels-only buildings.
            no_est, no_est_audit = extract_buildings(source, levels_height_m=None)
            no_est_by_id = {b["building_id"]: b for b in no_est}
            self.assertIsNone(no_est_by_id["osm:way:102"]["height_m"])
            self.assertEqual(no_est_audit["height_sources"]["null"], 2)

    def test_cli_works_offline_with_xml(self):
        with TemporaryDirectory() as directory:
            source = Path(directory) / "sample.osm"
            report_path = Path(directory) / "report.json"
            source.write_text(SAMPLE_OSM_XML, encoding="utf-8")
            proc = subprocess.run(
                [
                    sys.executable,
                    "data/simulation/osm_roads.py",
                    str(source),
                    "surgut",
                    "rev-1",
                    "100:1:2",
                    "--buildings",
                    "--report",
                    str(report_path),
                ],
                cwd=ROOT,
                check=True,
                capture_output=True,
                text=True,
            )
            payload = json.loads(proc.stdout)
            check_schema("Cartography", payload)
            self.assertEqual(len(payload["buildings"]), 4)
            report = json.loads(report_path.read_text(encoding="utf-8"))
            self.assertEqual(report["skipped_unclosed_ways_count"], 1)
            self.assertEqual(report["multipolygon_inner_rings_omitted_count"], 1)


class SurgutCartographyLayerTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.demo = json.loads(DEMO_INPUT.read_text(encoding="utf-8"))
        cls.carto = json.loads(CARTOGRAPHY_FILE.read_text(encoding="utf-8"))
        cls.report = json.loads(REPORT_FILE.read_text(encoding="utf-8"))

    def test_surgut_cartography_matches_schema_and_demo_roads(self):
        check_schema("Cartography", self.carto)
        base = self.demo["cartography"]
        self.assertEqual(self.carto["city_id"], "surgut")
        self.assertEqual(self.carto["city_id"], base["city_id"])
        self.assertEqual(self.carto["revision"], "surgut-demo-osm-20261128-3")
        self.assertEqual(self.carto["revision"], base["revision"])
        self.assertEqual(self.carto["source"], base["source"])
        returned = json.loads((ROOT / "data/simulation/surgut-return-template.json").read_text())
        roads = {road["road_id"]: road for road in self.carto["roads"]}
        for road in [*base["roads"], *returned["roads"]]:
            self.assertEqual(roads[road["road_id"]], road)
        self.assertLessEqual(set(returned["plan"]["road_ids"]), set(roads))

        buildings = self.carto["buildings"]
        self.assertGreater(len(buildings), 0)
        ids = [b["building_id"] for b in buildings]
        self.assertEqual(ids, sorted(set(ids)))

        zone_bboxes = [z["bbox"] for z in self.report["zones"]]
        self.assertEqual(len(zone_bboxes), 3)
        for building in buildings:
            outline = building["outline"]
            self.assertGreaterEqual(len(outline), 4)
            self.assertEqual(outline[0], outline[-1])
            self.assertTrue(
                any(
                    bb[0] <= lon <= bb[2] and bb[1] <= lat <= bb[3]
                    for lon, lat in outline
                    for bb in zone_bboxes
                ),
                building["building_id"],
            )
            # Strictly Surgut bounds (exclude Priobie ~65.6 lon / Megion ~76.1 lon).
            for lon, lat in outline:
                self.assertTrue(73.3 <= lon <= 73.6 and 61.2 <= lat <= 61.3, (building["building_id"], lon, lat))

    def test_surgut_cartography_report_matches_layer(self):
        self.assertEqual(self.report["web_camera"], [73.4005, 61.2523])
        self.assertEqual(self.report["layer_byte_size"], CARTOGRAPHY_FILE.stat().st_size)
        self.assertEqual(self.report["road_count"], len(self.carto["roads"]))
        self.assertEqual(self.report["building_count"], len(self.carto["buildings"]))
        self.assertEqual(sum(self.report["height_sources"].values()), len(self.carto["buildings"]))
        self.assertGreater(self.report["height_sources"]["tag:height"], 0)
        self.assertEqual(self.report["height_sources"].get("estimated:building:levels", 0), 0)
        self.assertGreater(self.report["multipolygon_inner_rings_omitted_count"], 0)

        road_ids = {road["road_id"] for road in self.carto["roads"]}
        for group in self.report["key_road_ids"].values():
            self.assertLessEqual(set(group), road_ids)

        stop_ids = {stop["stop_id"] for plan in self.demo["plans"] for stop in plan["stops"]}
        returned = json.loads((ROOT / "data/simulation/surgut-return-template.json").read_text())
        stop_ids.update(stop["stop_id"] for stop in returned["plan"]["stops"])
        for stop in self.report["key_stops_in_zones"]:
            self.assertIn(stop["stop_id"], stop_ids)

    def test_buildings_do_not_change_simulation_deliveries_or_ground_truth(self):
        baseline = simulate(self.demo)
        with_buildings = deepcopy(self.demo)
        with_buildings["cartography"]["buildings"] = self.carto["buildings"]
        check_schema("SimulationInput", with_buildings)

        enriched = simulate(with_buildings)
        check_schema("SimulationResult", enriched)
        self.assertEqual(enriched["deliveries"], baseline["deliveries"])
        self.assertEqual(enriched["ground_truth"], baseline["ground_truth"])
        self.assertEqual(enriched, baseline)
