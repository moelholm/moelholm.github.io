"""Fetch training since January 2025, keeping the rolling dashboard feed separate from history."""
from __future__ import annotations

import json
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Dict, List

import requests

API_BASE = "https://www.strava.com/api/v3"
TRAINING_DAYS = 183
HISTORY_START = date(2025, 1, 1)
PER_PAGE = 200
EXCLUDED = ("Walk", "Handcycle", "Velomobile")
PHOTO_SIZE = 1000
PHOTO_MAX = 6
PHOTO_FETCHES_PER_RUN = 30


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
        "workout": int(activity.get("workout_type") or 0),  # runs: 1 race, 2 long run, 3 workout
        "kudos": int(activity.get("kudos_count") or 0),
    }


def photo_urls(items: Any) -> List[str]:
    """Strava photo objects -> CDN urls, without placeholders."""
    urls: List[str] = []
    for item in items if isinstance(items, list) else []:
        sizes = item.get("urls") if isinstance(item, dict) else None
        if not isinstance(sizes, dict) or not sizes:
            continue
        url = sizes[max(sizes, key=lambda k: int(k) if str(k).isdigit() else 0)]
        if isinstance(url, str) and url.startswith("https://") and "placeholder-photo" not in url:
            urls.append(url)
    return urls[:PHOTO_MAX]


def fetch_photos(headers: Dict[str, str], act_id: str) -> List[str] | None:
    """None when Strava refuses (e.g. rate limited) so the caller can stop asking."""
    r = requests.get(f"{API_BASE}/activities/{act_id}/photos", headers=headers, timeout=30,
                     params={"size": PHOTO_SIZE, "photo_sources": "true"})
    return photo_urls(r.json()) if r.status_code == 200 else None


def add_photos(token: str, activities: List[Dict[str, Any]], entries: List[Dict[str, Any]],
               cached: Dict[str, Dict[str, Any]], log=print) -> None:
    """Attach photos to entries; reuse cached ones while the activity's photo count is unchanged."""
    headers = {"Authorization": f"Bearer {token}", "Accept": "application/json"}
    counts = {str(a.get("id")): int(a.get("total_photo_count") or 0) for a in activities}
    budget = PHOTO_FETCHES_PER_RUN
    for e in entries:
        count, old = counts.get(e["id"], 0), cached.get(e["id"]) or {}
        if not count:
            continue
        if old.get("photo_count") == count:
            e["photos"], e["photo_count"] = old.get("photos", []), count
            continue
        if budget <= 0:
            continue
        budget -= 1
        urls = fetch_photos(headers, e["id"])
        if urls is None:
            log("photo lookup refused by Strava; the rest waits for the next run")
            budget = 0
            continue
        e["photos"], e["photo_count"] = urls, count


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


def sync_training(token: str, repo_root: Path, log=print, *, today: date | None = None) -> int:
    today = today or datetime.now(timezone.utc).date()
    recent_from = max(HISTORY_START, today - timedelta(days=TRAINING_DAYS - 1))
    target = repo_root / "site" / "_data" / "training.json"
    archive = target.with_name("training_history.json")
    history = json.loads(archive.read_text(encoding="utf-8")) if archive.exists() else {}
    # Once backfilled, refresh the rolling feed plus anything newly crossing into history.
    start = min(recent_from, date.fromisoformat(history["through"]) + timedelta(days=1)) if history else HISTORY_START
    # Strava compares UTC instants; the training log uses the activity's local calendar day.
    after = int(datetime.combine(start - timedelta(days=1), datetime.min.time(), timezone.utc).timestamp())
    activities = [a for a in fetch_since(token, after) if is_training(a)]
    ordered = sorted((compact(a) for a in activities), key=lambda e: (e["date"], e["time"]), reverse=True)
    entries = [e for e in ordered if e["date"] >= recent_from.isoformat()]
    cached = {e["id"]: e for e in json.loads(target.read_text(encoding="utf-8"))} if target.exists() else {}
    add_photos(token, activities, entries, cached, log)
    older = [e for e in ordered if start.isoformat() <= e["date"] < recent_from.isoformat()]
    for e in older:
        old = cached.get(e["id"], {})
        if old.get("photos"):
            e["photos"] = old["photos"]
    # Keep untouched history; the overlap before `start` only handles time zones.
    fresh_ids = {e["id"] for e in ordered if e["date"] >= start.isoformat()}
    older.extend(e for e in history.get("activities", []) if e["date"] < start.isoformat() and e["id"] not in fresh_ids)
    archive_data = {"through": (recent_from - timedelta(days=1)).isoformat(), "activities": older}
    target.parent.mkdir(parents=True, exist_ok=True)
    archive.write_text(json.dumps(archive_data, ensure_ascii=False, separators=(",", ":")) + "\n", encoding="utf-8")
    target.write_text(json.dumps(entries, indent=1, ensure_ascii=False) + "\n", encoding="utf-8")
    log(f"wrote {len(entries)} recent and {len(older)} archived training activities")
    return len(entries) + len(older)
