"""Publish tracks and ascent for Strava activities linked from race reports."""
import json
import math
import time
from datetime import datetime, timezone
from pathlib import Path
from xml.etree import ElementTree as ET
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

import requests

if __package__:
    from .strava_publication import READ_RESERVE, activity_id, is_public, record_quota
else:
    from strava_publication import READ_RESERVE, activity_id, is_public, record_quota

TRACK_POINTS = 2000
MAX_GPX_BYTES = 16 * 1024 * 1024


def is_race(activity):
    try:
        return int(activity.get("workout_type") or 0) == 1  # Strava's "Race" run type
    except (TypeError, ValueError):
        return False


def race_activity_ids(activities):
    """Public Strava activities flagged as races. Race reports only add links; they never add races."""
    return {activity_id(a) for a in activities if is_public(a) and is_race(a)}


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


def owner_track(token, aid, quota=None):
    """Race routes from the owner's streams; the signed-out GPX export always requires a login."""
    response = requests.get(f"https://www.strava.com/api/v3/activities/{aid}/streams",
                            headers={"Authorization": f"Bearer {token}"},
                            params={"keys": "latlng,distance,altitude,time", "key_by_type": "true"}, timeout=30)
    record_quota(response, quota)
    if response.status_code in (403, 404, 410):
        return None
    response.raise_for_status()
    streams = response.json()
    latlng = streams.get("latlng", {}).get("data") or []
    altitude = streams.get("altitude", {}).get("data") or []
    times = streams.get("time", {}).get("data") or []
    distance = streams.get("distance", {}).get("data") or []
    count = min(TRACK_POINTS, len(latlng))
    if count < 2:
        return None
    points = []
    for n in range(count):
        i = round(n * (len(latlng) - 1) / (count - 1))
        pair = latlng[i]
        if not (isinstance(pair, list) and len(pair) == 2 and all(isinstance(v, (int, float)) and math.isfinite(v) for v in pair)):
            return None
        lat, lon = pair
        if not (-90 <= lat <= 90 and -180 <= lon <= 180):
            return None
        alt = altitude[i] if i < len(altitude) and isinstance(altitude[i], (int, float)) and math.isfinite(altitude[i]) else None
        sec = times[i] if i < len(times) and isinstance(times[i], (int, float)) else None
        dist = distance[i] if i < len(distance) and isinstance(distance[i], (int, float)) and math.isfinite(distance[i]) else None
        points.append([round(lat, 5), round(lon, 5), round(dist) if dist is not None else None,
                       round(alt) if alt is not None else None, round(sec) if sec is not None else None])
    return {"start": None, "zone": "UTC", "points": points}


def altitude_profile(token, aid, quota=None):
    response = requests.get(f"https://www.strava.com/api/v3/activities/{aid}/streams",
                            headers={"Authorization": f"Bearer {token}"},
                            params={"keys": "altitude", "key_by_type": "true"}, timeout=30)
    record_quota(response, quota)
    if response.status_code in (403, 404, 410):
        return []
    response.raise_for_status()
    values = response.json().get("altitude", {}).get("data", [])
    if not values or not all(isinstance(v, (int, float)) and math.isfinite(v) for v in values):
        return []
    count = min(160, len(values))
    return [round(values[round(i * (len(values) - 1) / (count - 1))]) for i in range(count)] if count > 1 else []


def track_revision(activity):
    """Changes whenever the recorded track is edited upstream."""
    return "/".join(str(activity.get(k) or 0) for k in ("distance", "elapsed_time", "moving_time", "start_date"))


def sync_routes(repo_root: Path, activities, token, log=print, *, output_root=None, quota=None):
    if quota is None:
        quota = {}

    def read(fetch, aid):
        if quota.get("blocked") or ("deadline" in quota and time.monotonic() >= quota["deadline"]):
            return None
        try:
            if fetch is public_track:
                return fetch(aid)
            if "left" in quota:
                window, daily = quota["left"]
                if window <= READ_RESERVE[0] or daily <= READ_RESERVE[1]:
                    return None
            return fetch(token, aid, quota)
        except requests.HTTPError as error:
            if error.response is None or error.response.status_code != 429:
                raise
            quota["blocked"] = True
            log("Deferring remaining Strava reads: HTTP 429 during route refresh")
            return None

    site = repo_root / "site"
    output = (output_root or repo_root) / "site"
    routes = output / "_data/routes"
    tracks = output / "assets/race-tracks"
    public = {activity_id(a): a for a in activities if is_public(a)}
    allowed = race_activity_ids(activities) & public.keys()
    fresh = {}
    for aid in sorted(allowed):
        cached = site / "assets/race-tracks" / f"{aid}.json"
        # Reuse a track to spare the quota until the activity is edited upstream (cropped, trimmed or replaced).
        revision = track_revision(public[aid])
        track = json.loads(cached.read_text()) if cached.exists() else None
        if not track or track.get("revision") != revision:
            track = read(public_track, aid) or read(owner_track, aid)
        if track:
            track["revision"] = revision
            if not track["start"] and public[aid].get("start_date"):
                track["start"] = str(public[aid]["start_date"]).replace("Z", "+00:00")
            zone = (str(public[aid].get("timezone") or "").split() or ["UTC"])[-1]
            try:
                track["zone"] = ZoneInfo(zone).key
            except (ValueError, ZoneInfoNotFoundError):
                track["zone"] = "UTC"
            fresh[aid] = track
    for directory, keep in ((routes, allowed), (tracks, fresh)):
        directory.mkdir(parents=True, exist_ok=True)
        for old in directory.glob("*.json"):
            if old.stem not in keep:
                old.unlink()
    for aid, track in fresh.items():
        (tracks / f"{aid}.json").write_text(json.dumps(track, separators=(",", ":")) + "\n")
    today = datetime.now(timezone.utc).date().isoformat()
    for aid in sorted(allowed):
        record = {"track": aid in fresh, "elevation": public[aid].get("total_elevation_gain")}
        if aid not in fresh or any(p[3] is None for p in fresh[aid]["points"]):
            cached = site / "_data/routes" / f"{aid}.json"
            previous = json.loads(cached.read_text()) if cached.exists() else {}
            unchanged = previous.get("elevation") == record["elevation"] and "altitude" in previous
            if unchanged:
                record["altitude"] = previous["altitude"]
                if "profile_checked" in previous:
                    record["profile_checked"] = previous["profile_checked"]
            if record.get("profile_checked") != today:
                profile = read(altitude_profile, aid)
                if profile is not None:
                    record.update(altitude=profile, profile_checked=today)
        (routes / f"{aid}.json").write_text(json.dumps(record) + "\n")
    log(f"Published {len(fresh)} verified race tracks")
    return len(fresh)
