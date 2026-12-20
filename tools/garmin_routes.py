"""Decode an explicitly approved Garmin race original in memory, without exporting device data."""
import io
import math
from datetime import datetime, timezone
from xml.etree import ElementTree as ET
from zipfile import BadZipFile, ZipFile
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from garmin_fit_sdk import Decoder, Stream


TRACK_POINTS = 2000
MAX_FILE_BYTES = 32 * 1024 * 1024


def sampled(values, limit):
    count = min(len(values), limit)
    if count < 2:
        return []
    return [values[round(i * (len(values) - 1) / (count - 1))] for i in range(count)]


def sample_segments(points, breaks):
    if len(points) <= TRACK_POINTS:
        return points, breaks
    boundaries = [0, *breaks, len(points)]
    segments = list(zip(boundaries, boundaries[1:]))
    endpoints = sum(min(2, end - start) for start, end in segments)
    if endpoints > TRACK_POINTS:
        raise ValueError("Too many disconnected track segments")
    # Reserve both ends, then distribute remaining samples by interior point count.
    remaining = TRACK_POINTS - endpoints
    interior = len(points) - endpoints
    result, gaps = [], []
    for start, end in segments:
        if result:
            gaps.append(len(result))
        if end == start + 1:
            result.append(points[start])
            continue
        available = end - start - 2
        extra = round(remaining * available / interior) if interior else 0
        result.extend(sampled(points[start:end], extra + 2))
        remaining -= extra
        interior -= available
    return result, gaps


def fit_records(data):
    decoder = Decoder(Stream.from_byte_array(bytearray(data)))
    messages, errors = decoder.read(merge_heart_rates=False)
    if errors or len(messages.get("file_id_mesgs", [])) != 1 or messages["file_id_mesgs"][0]["type"] != "activity":
        raise ValueError("Invalid FIT activity")
    if len(messages.get("session_mesgs", [])) > 1:
        raise ValueError("Cannot join multiple FIT sessions")
    for record in messages.get("record_mesgs", []):
        lat, lon = record.get("position_lat"), record.get("position_long")
        if lat is not None and lon is not None:
            lat, lon = lat * 180 / 2**31, lon * 180 / 2**31
        yield (lat, lon, record.get("distance"), record.get("enhanced_altitude", record.get("altitude")),
               record.get("timestamp"))


def gpx_records(data):
    try:
        root = ET.fromstring(data)
    except ET.ParseError:
        raise ValueError("Invalid GPX activity") from None
    tracks = root.findall("{*}trk")
    if root.tag not in ("{http://www.topografix.com/GPX/1/1}gpx", "{http://www.topografix.com/GPX/1/0}gpx") or len(tracks) != 1:
        raise ValueError("Expected one GPX track")
    for segment in tracks[0].findall("{*}trkseg"):
        yield None, None, None, None, None
        for point in segment.findall("{*}trkpt"):
            timestamp = datetime.fromisoformat(point.findtext("{*}time", "").replace("Z", "+00:00"))
            if timestamp.tzinfo is None:
                raise ValueError("Missing GPX timezone")
            elevation = point.findtext("{*}ele")
            yield (float(point.attrib["lat"]), float(point.attrib["lon"]), None,
                   float(elevation) if elevation is not None else None, timestamp)


def decode(data, detail):
    try:
        with ZipFile(io.BytesIO(data)) as archive:
            files = [f for f in archive.infolist() if not f.is_dir()]
            formats = (".fit",) if (detail.get("metadataDTO") or {}).get("manualActivity") else (".fit", ".gpx")
            if len(files) != 1 or not files[0].filename.lower().endswith(formats):
                raise ValueError("Expected one FIT or GPX file")
            if files[0].file_size > MAX_FILE_BYTES:
                raise ValueError("Oversized activity file")
            reader = gpx_records if files[0].filename.lower().endswith(".gpx") else fit_records
            records = reader(archive.read(files[0]))
    except BadZipFile:
        raise ValueError("Invalid Garmin archive") from None

    summary = detail["summaryDTO"]
    start = datetime.fromisoformat(summary["startTimeGMT"]).replace(tzinfo=timezone.utc)
    zone = (detail.get("timeZoneUnitDTO") or {}).get("timeZone") or "UTC"
    try:
        ZoneInfo(zone)
    except ZoneInfoNotFoundError:
        raise ValueError("Unknown race timezone") from None
    points, heights, breaks = [], [], []
    gap = False
    for lat, lon, distance, altitude, timestamp in records:
        if altitude is not None:
            heights.append(round(altitude))
        if lat is None or lon is None:
            gap = gap or bool(points)
            continue
        if not (-90 <= lat <= 90 and -180 <= lon <= 180):
            raise ValueError("Invalid track coordinates")
        if gap:
            breaks.append(len(points))
            gap = False
        if distance is not None and (not math.isfinite(distance) or distance < 0):
            raise ValueError("Invalid race distance")
        seconds = round((timestamp - start).total_seconds())
        if (seconds < 0 or seconds > math.ceil(summary["elapsedDuration"])
                or points and seconds < points[-1][4]):
            raise ValueError("Track outside activity time range")
        points.append([round(lat, 5), round(lon, 5), round(distance) if distance is not None else None,
                       round(altitude) if altitude is not None else None, seconds])
    if len(points) < 2:
        return None, sampled(heights, 160)
    if any(point[2] is None for point in points):
        for point in points:
            point[2] = None
    elif any(a[2] > b[2] for a, b in zip(points, points[1:])):
        raise ValueError("Decreasing race distance")
    profile = sampled(heights, 160) if any(p[3] is None for p in points) else []
    points, breaks = sample_segments(points, breaks)
    track = {"start": start.isoformat(), "zone": zone, "points": points}
    if breaks:
        track["breaks"] = breaks
    return track, profile
