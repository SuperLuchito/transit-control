"""Measure a GPS position against a directed route."""

from itertools import pairwise

from pyproj import Transformer
from pyproj.enums import TransformDirection
from shapely import LineString, Point, distance, line_interpolate_point, line_locate_point


def measure_route(
    coordinates: list[list[int | float]], position: list[int | float]
) -> tuple[float, float]:
    """Return (distance_m, progress_m) for a valid WGS84 route and position."""
    return measure_route_positions(coordinates, [position])[0]


def measure_route_positions(
    coordinates: list[list[int | float]], positions: list[list[int | float]]
) -> list[tuple[float, float]]:
    """Measure several positions using the same projected route."""
    line, projection = _project_route(coordinates)
    return [
        _measure_projected(line, Point(projection.transform(*position, errcheck=True)))
        for position in positions
    ]


def nearest_route_positions(coordinates: list, positions: list) -> list[list[float]]:
    """Project the same metric points used to measure the distance back to WGS84."""
    if not positions:
        return []
    line, projection = _project_route(coordinates)
    east, north = projection.transform(*zip(*positions), errcheck=True)
    anchors = [line_interpolate_point(line, line_locate_point(line, Point(x, y)))
               if line.length else line.interpolate(0) for x, y in zip(east, north)]
    lon, lat = projection.transform([point.x for point in anchors], [point.y for point in anchors],
                                    direction=TransformDirection.INVERSE, errcheck=True)
    return [[x, y] for x, y in zip(lon, lat)]


def locate_route_parts(plan: dict, positions: list) -> list[str]:
    """Locate the nearest plan part to each event's first outside observation."""
    if not positions:
        return []
    road_ids = plan["road_ids"]
    if len(road_ids) == 1:
        return [road_ids[0]] * len(positions)

    line, projection = _project_route(plan["coordinates"])
    segments = [LineString(pair) for pair in pairwise(line.coords)]
    return [
        route_part_id(plan, _nearest_segment(segments, Point(projection.transform(*position, errcheck=True))))
        for position in positions
    ]


def route_part_id(plan, segment_index):
    road_ids = plan["road_ids"]
    if len(road_ids) == 1:
        return road_ids[0]
    if len(road_ids) == len(plan["coordinates"]) - 1:
        return road_ids[segment_index]
    # shortcut: use a shape reference until producers supply the road-to-shape mapping.
    return f"shape-segment:{segment_index}"


def _nearest_segment(segments, point):
    candidates = [
        (segment.distance(point), index) for index, segment in enumerate(segments) if segment.length
    ]
    return min(candidates)[1] if candidates else 0


def _project_route(coordinates):
    origin_lon, origin_lat = coordinates[0]
    projection = Transformer.from_crs(
        "EPSG:4326",
        f"+proj=aeqd +lon_0={origin_lon} +lat_0={origin_lat} +datum=WGS84 +units=m",
        always_xy=True,
    )
    longitudes, latitudes = zip(*coordinates, strict=True)
    eastings, northings = projection.transform(longitudes, latitudes, errcheck=True)
    return LineString(zip(eastings, northings, strict=True)), projection


def _measure_projected(line: LineString, point: Point) -> tuple[float, float]:
    distance_m = float(distance(line, point))
    progress_m = 0.0 if line.length == 0 else float(line_locate_point(line, point))
    return distance_m, progress_m
