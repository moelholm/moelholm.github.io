"""Cache race geometry and aligned Strava stream samples. Track files load on race selection."""
from __future__ import annotations

import json
import re
from pathlib import Path

import requests

API_BASE = "https://www.strava.com/api/v3"
ACTIVITY_ID = re.compile(r"^race_results_strava:\s*[\"']?https?://www\.strava\.com/activities/(\d+)", re.MULTILINE)
MAX_NEW_PER_RUN = 10
TRACK_POINTS = 2000


def race_activity_ids(running_dir: Path) -> list[str]:
    ids = []
    for post in sorted(running_dir.glob("*.md"), reverse=True):
        match = ACTIVITY_ID.search(post.read_text(encoding="utf-8"))
        if match and match[1] not in ids:
            ids.append(match[1])
    return ids


def get(token, path, **params):
    response = requests.get(f"{API_BASE}/activities/{path}", params=params,
                            headers={"Authorization": f"Bearer {token}"}, timeout=30)
    response.raise_for_status()
    return response.json()


def track_samples(streams):
    """Keep the original stream index across channels, including both endpoints."""
    coords = streams.get("latlng", {}).get("data", [])
    count = min(len(coords), TRACK_POINTS)
    if count < 2:
        return []
    channels = [streams.get(key, {}).get("data", []) for key in ("distance", "altitude", "time")]
    points = []
    for n in range(count):
        i = round(n * (len(coords) - 1) / (count - 1))
        points.append([*map(lambda v: round(v, 5), coords[i]),
                       *(round(c[i]) if len(c) == len(coords) and c[i] is not None else None for c in channels)])
    return points


def sync_routes(token: str, repo_root: Path, log=print) -> int:
    site = repo_root / "site"
    routes = site / "_data/routes"
    tracks = site / "assets/race-tracks"
    routes.mkdir(parents=True, exist_ok=True)
    tracks.mkdir(parents=True, exist_ok=True)
    attempted = written = 0
    for aid in race_activity_ids(site / "blog_collections/_running"):
        target = routes / f"{aid}.json"
        route = json.loads(target.read_text()) if target.exists() else {}
        if "track" in route:
            continue
        if attempted >= MAX_NEW_PER_RUN:
            break
        attempted += 1
        try:
            activity = get(token, aid)
            geometry = activity.get("map") or {}
            route["polyline"] = route.get("polyline") or geometry.get("polyline") or geometry.get("summary_polyline") or ""
            streams = get(token, f"{aid}/streams", keys="latlng,distance,altitude,time", key_by_type="true") if route["polyline"] else {}
        except requests.HTTPError as error:
            if error.response.status_code == 404:
                log(f"No activity or streams for race {aid}")
                streams = {}
            else:
                raise
        points = track_samples(streams)
        route["track"] = bool(points)
        if points:
            track = {"start": activity.get("start_date"), "zone": (activity.get("timezone") or "").split(" ")[-1],
                     "points": points}
            (tracks / f"{aid}.json").write_text(json.dumps(track, separators=(",", ":")) + "\n")
        target.write_text(json.dumps(route) + "\n")
        written += 1
    log(f"Updated {written} race routes")
    return written
