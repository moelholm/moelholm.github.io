"""Rolling six-month training base for the dashboard.

Writes site/_data/training.json: one compact entry per Strava activity of the last
TRAINING_DAYS days, used by the dashboard and the paginated activities page. Rides (commuting) and walks are not training and are left out.
"""
from __future__ import annotations

import json
import time
from pathlib import Path
from typing import Any, Dict, List

import requests

API_BASE = "https://www.strava.com/api/v3"
TRAINING_DAYS = 183
PER_PAGE = 200
EXCLUDED = ("Walk", "Handcycle", "Velomobile")


def is_training(activity: Dict[str, Any]) -> bool:
    sport = str(activity.get("sport_type") or activity.get("type") or "")
    return not activity.get("commute") and "Ride" not in sport and sport not in EXCLUDED


def compact(activity: Dict[str, Any]) -> Dict[str, Any]:
    start = str(activity.get("start_date_local") or activity.get("start_date"))
    return {
        "id": str(activity.get("id")),
        "name": str(activity.get("name") or ""),
        "date": start[:10],
        "time": start[11:16],
        "sport": str(activity.get("sport_type") or activity.get("type")),
        "distance": round(activity.get("distance") or 0),
        "elevation": round(activity.get("total_elevation_gain") or 0),
        "moving": int(activity.get("moving_time") or 0),
    }


def fetch_since(token: str, after: int) -> List[Dict[str, Any]]:
    headers = {"Authorization": f"Bearer {token}", "Accept": "application/json"}
    items: List[Dict[str, Any]] = []
    page = 1
    while True:
        r = requests.get(f"{API_BASE}/athlete/activities", headers=headers, timeout=30,
                         params={"after": after, "per_page": PER_PAGE, "page": page})
        if r.status_code != 200:
            raise RuntimeError(f"activities returned {r.status_code}: {r.text[:200]}")
        batch = r.json()
        items.extend(batch)
        if len(batch) < PER_PAGE:
            return items
        page += 1


def sync_training(token: str, repo_root: Path, log=print) -> int:
    after = int(time.time()) - TRAINING_DAYS * 86400
    entries = sorted((compact(a) for a in fetch_since(token, after) if is_training(a)), key=lambda e: (e["date"], e["time"]), reverse=True)
    target = repo_root / "site" / "_data" / "training.json"
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_text(json.dumps(entries, indent=1, ensure_ascii=False) + "\n", encoding="utf-8")
    log(f"wrote {len(entries)} training activities")
    return len(entries)
