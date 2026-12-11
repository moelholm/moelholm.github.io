"""Persist Strava route polylines for race posts.

For every race post that links to a Strava activity (race_results_strava) a file
site/_data/routes/<activity_id>.json is written once: {"polyline": "<encoded>"}.
Existing files are never refetched, so routes survive the rolling activity window.
"""
from __future__ import annotations

import json
import re
from pathlib import Path
from typing import List

import requests

API_BASE = "https://www.strava.com/api/v3"
ACTIVITY_ID = re.compile(r"^race_results_strava:\s*[\"']?https?://www\.strava\.com/activities/(\d+)", re.MULTILINE)
MAX_NEW_PER_RUN = 20  # stay well below Strava's 100 requests / 15 minutes


def race_activity_ids(running_dir: Path) -> List[str]:
    ids: List[str] = []
    for post in sorted(running_dir.glob("*.md")):
        m = ACTIVITY_ID.search(post.read_text(encoding="utf-8"))
        if m and m.group(1) not in ids:
            ids.append(m.group(1))
    return ids


def fetch_polyline(token: str, activity_id: str) -> str:
    r = requests.get(
        f"{API_BASE}/activities/{activity_id}",
        headers={"Authorization": f"Bearer {token}", "Accept": "application/json"},
        timeout=30,
    )
    if r.status_code != 200:
        raise RuntimeError(f"activity {activity_id} returned {r.status_code}")
    activity_map = r.json().get("map") or {}
    return activity_map.get("polyline") or activity_map.get("summary_polyline") or ""


def sync_routes(token: str, repo_root: Path, log=print) -> int:
    routes_dir = repo_root / "site" / "_data" / "routes"
    routes_dir.mkdir(parents=True, exist_ok=True)
    written = 0
    for activity_id in race_activity_ids(repo_root / "site" / "blog_collections" / "_running"):
        if written >= MAX_NEW_PER_RUN:
            break
        target = routes_dir / f"{activity_id}.json"
        if target.exists():
            continue
        try:
            polyline = fetch_polyline(token, activity_id)
        except Exception as e:
            log(f"route {activity_id}: {e}")
            continue
        if polyline:
            target.write_text(json.dumps({"polyline": polyline}) + "\n", encoding="utf-8")
            written += 1
    log(f"wrote {written} new routes")
    return written
