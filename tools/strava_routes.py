"""Publish only explicitly selected race tracks that Strava serves to a signed-out visitor."""
import json
import math
import re
from datetime import datetime
from pathlib import Path
from xml.etree import ElementTree as ET
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

import requests

if __package__:
    from .strava_publication import activity_id, is_public
else:
    from strava_publication import activity_id, is_public

ACTIVITY_ID = re.compile(r"""^race_results_strava:[ \t]*["']?https://www\.strava\.com/activities/([0-9]+)(?:/overview)?/?["']?[ \t]*$""", re.M)
TRACK_POINTS = 2000
MAX_GPX_BYTES = 16 * 1024 * 1024


def race_activity_ids(site):
    allowed = json.loads((site / "_data/public_race_tracks.json").read_text())
    if not isinstance(allowed, list) or not all(isinstance(v, str) and re.fullmatch(r"[1-9][0-9]*", v) for v in allowed):
        raise ValueError("Invalid public_race_tracks allowlist")
    ids = set()
    for post in (site / "blog_collections/_running").glob("*.md"):
        parts = post.read_text().split("---", 2)
        if len(parts) == 3 and not parts[0].strip():
            match = ACTIVITY_ID.search(parts[1])
            if match and match[1] in allowed:
                ids.add(match[1])
    return ids


def track_from_public_gpx(data):
    """Keep only a single continuous public segment; never join across a hidden gap."""
    root = ET.fromstring(data)
    if root.tag != "{http://www.topografix.com/GPX/1/1}gpx":
        return None
    segments = root.findall("{*}trk/{*}trkseg")
    if len(segments) != 1:
        return None
    nodes = segments[0].findall("{*}trkpt")
    count = min(TRACK_POINTS, len(nodes))
    if count < 2:
        return None
    points = []
    start = None
    for n in range(count):
        node = nodes[round(n * (len(nodes) - 1) / (count - 1))]
        lat, lon = (float(node.attrib[k]) for k in ("lat", "lon"))
        if not (-90 <= lat <= 90 and -180 <= lon <= 180):
            return None
        ele = node.findtext("{*}ele")
        altitude = float(ele) if ele else None
        if altitude is not None and not math.isfinite(altitude):
            return None
        timestamp = node.findtext("{*}time")
        dt = datetime.fromisoformat(timestamp.replace("Z", "+00:00")) if timestamp else None
        if dt is not None and dt.tzinfo is None:
            dt = None
        if n == 0:
            start = dt
        points.append([round(lat, 5), round(lon, 5), None, round(altitude) if altitude is not None else None,
                       round((dt - start).total_seconds()) if dt and start else None])
    return {"start": start.isoformat() if start else None, "zone": "UTC", "points": points}


def public_track(aid):
    # Owner streams/polylines can contain coordinates hidden from other viewers.
    # No token, ambient .netrc credentials, cookies or redirects to a login page.
    with requests.Session() as session:
        session.trust_env = False
        with session.get(f"https://www.strava.com/activities/{aid}/export_gpx",
                         allow_redirects=False, stream=True, timeout=30) as response:
            if response.status_code in (401, 403, 404, 410) or 300 <= response.status_code < 400:
                return None
            response.raise_for_status()
            if response.status_code != 200 or "html" in response.headers.get("Content-Type", "").lower():
                return None
            data = bytearray()
            for chunk in response.iter_content(64 * 1024):
                data.extend(chunk)
                if len(data) > MAX_GPX_BYTES:
                    return None
    try:
        return track_from_public_gpx(data)
    except (ET.ParseError, ValueError, KeyError, OverflowError):
        return None


def sync_routes(repo_root: Path, activities, log=print, *, output_root=None):
    site = repo_root / "site"
    output = (output_root or repo_root) / "site"
    routes = output / "_data/routes"
    tracks = output / "assets/race-tracks"
    public = {activity_id(a): a for a in activities if is_public(a)}
    allowed = race_activity_ids(site) & public.keys()
    fresh = {}
    for aid in sorted(allowed):
        track = public_track(aid)
        if track:
            zone = (str(public[aid].get("timezone") or "").split() or ["UTC"])[-1]
            try:
                track["zone"] = ZoneInfo(zone).key
            except (ValueError, ZoneInfoNotFoundError):
                track["zone"] = "UTC"
            fresh[aid] = track
    for directory in (routes, tracks):
        directory.mkdir(parents=True, exist_ok=True)
        for old in directory.glob("*.json"):
            if old.stem not in fresh:
                old.unlink()
    for aid, track in fresh.items():
        (tracks / f"{aid}.json").write_text(json.dumps(track, separators=(",", ":")) + "\n")
        (routes / f"{aid}.json").write_text('{"track":true,"public_gpx":true}\n')
    log(f"Published {len(fresh)} verified race tracks")
    return len(fresh)
