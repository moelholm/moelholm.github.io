"""Fetch training since January 2025, keeping the rolling dashboard feed separate from history."""
from __future__ import annotations

import json
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Dict, List
from urllib.parse import urlsplit

import requests
if __package__:
    from .strava_publication import activity_id, is_public
else:
    from strava_publication import activity_id, is_public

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
        "id": activity_id(activity),
        "visibility": "everyone",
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


def photo_renditions(items: Any, activity: dict, max_size: int | None = None):
    """Keep public photo attachments from the requested activity, never image bytes."""
    if not isinstance(items, list):
        raise ValueError("Unexpected Strava photo response")
    if not is_public(activity):
        return
    aid = activity_id(activity)
    owner = (activity.get("athlete") or {}).get("id")
    for item in items:
        if not isinstance(item, dict) or item.get("private", False) is not False or item.get("hidden", False) is not False:
            continue
        if "activity_id" in item and str(item["activity_id"]) != aid:
            continue
        if "activity_visibility" in item and item["activity_visibility"] != "everyone":
            continue
        if "visibility" in item:
            if not is_public(item):
                continue
        else:
            if str(item.get("activity_id")) != aid:
                continue
            # Strava's native attachments normally identify the athlete and parent,
            # not a separate photo audience. Only inherit for the parent's own photos.
            if "activity_visibility" not in item and not (
                owner and str(item.get("athlete_id")) == str(owner) and item.get("source") == 1
            ):
                continue
        if item.get("placeholder_image"):
            continue
        sizes = item.get("urls")
        if not isinstance(sizes, dict) or not sizes:
            continue
        keys = [k for k in sizes if str(k).isdigit() and (max_size is None or 0 < int(k) <= max_size)]
        if not keys:
            continue
        url = sizes[max(keys, key=int)]
        if not isinstance(url, str) or not url.startswith("https://"):
            continue
        host = urlsplit(url).hostname or ""
        if host.endswith((".cloudfront.net", ".strava.com")) and "placeholder-photo" not in url:
            yield item.get("unique_id") or item.get("id"), url


def fetch_photos(headers: Dict[str, str], activity: dict) -> List[str] | None:
    """None when Strava refuses (e.g. rate limited) so the caller can stop asking."""
    r = requests.get(f"{API_BASE}/activities/{activity_id(activity)}/photos", headers=headers, timeout=30,
                     params={"size": PHOTO_SIZE, "photo_sources": "true"})
    return [url for _, url in photo_renditions(r.json(), activity)][:PHOTO_MAX] if r.status_code == 200 else None


def add_photos(token: str, activities: List[Dict[str, Any]], entries: List[Dict[str, Any]],
               recent_ids: set[str], log=print) -> None:
    """Only attach freshly verified photos. The recent collection supplies its own media."""
    headers = {"Authorization": f"Bearer {token}", "Accept": "application/json"}
    with_photos = {activity_id(a): a for a in activities if a.get("total_photo_count")}
    budget = PHOTO_FETCHES_PER_RUN
    for e in entries:
        if e["id"] not in with_photos or e["id"] in recent_ids:
            continue
        if budget <= 0:
            continue
        budget -= 1
        urls = fetch_photos(headers, with_photos[e["id"]])
        if urls is None:
            log("photo lookup refused by Strava; the rest waits for the next run")
            budget = 0
            continue
        e["photos"], e["photo_count"] = urls, len(urls)


def fetch_since(token: str, after: int) -> List[Dict[str, Any]]:
    headers = {"Authorization": f"Bearer {token}", "Accept": "application/json"}
    items: List[Dict[str, Any]] = []
    seen = set()
    before = int(datetime.now(timezone.utc).timestamp()) + 1
    page = 1
    while True:
        r = requests.get(f"{API_BASE}/athlete/activities", headers=headers, timeout=30,
                         params={"after": after, "before": before, "per_page": PER_PAGE, "page": page})
        if r.status_code != 200:
            raise RuntimeError(f"activities returned {r.status_code}")
        batch = r.json()
        if not isinstance(batch, list) or not all(isinstance(a, dict) for a in batch):
            raise RuntimeError("Unexpected Strava activity page")
        if not batch:
            return items
        for a in batch:
            aid = activity_id(a)
            if aid in seen:
                raise RuntimeError("Activity listing changed during pagination; retry the sync")
            seen.add(aid)
            if is_public(a):
                items.append(a)
        page += 1


def sync_training(token: str, repo_root: Path, log=print, *, today: date | None = None,
                  activities=None, recent_ids=frozenset()) -> int:
    today = today or datetime.now(timezone.utc).date()
    recent_from = max(HISTORY_START, today - timedelta(days=TRAINING_DAYS - 1))
    target = repo_root / "site" / "_data" / "training.json"
    archive = target.with_name("training_history.json")
    if activities is None:
        after = int(datetime.combine(HISTORY_START - timedelta(days=1), datetime.min.time(), timezone.utc).timestamp())
        activities = fetch_since(token, after)
    activities = [a for a in activities if is_public(a) and is_training(a)]
    ordered = sorted((compact(a) for a in activities), key=lambda e: (e["date"], e["time"]), reverse=True)
    entries = [e for e in ordered if e["date"] >= recent_from.isoformat()]
    add_photos(token, activities, entries, recent_ids, log)
    older = [e for e in ordered if HISTORY_START.isoformat() <= e["date"] < recent_from.isoformat()]
    months = {}
    for row in older:
        month = date.fromisoformat(row["date"]).strftime("%Y-%m")
        months.setdefault(month, []).append(row)
    history = repo_root / "site" / "training" / "history"
    history.mkdir(parents=True, exist_ok=True)
    for path in history.glob("????-??.json"):
        if path.stem not in months:
            path.unlink()
    for month, rows in months.items():
        (history / f"{month}.json").write_text(json.dumps(rows, ensure_ascii=False, separators=(",", ":")) + "\n", encoding="utf-8")
    archive_data = {"through": (recent_from - timedelta(days=1)).isoformat(),
                    "months": list(months), "by_id": {row["id"]: row["date"][:7] for row in older}}
    target.parent.mkdir(parents=True, exist_ok=True)
    archive.write_text(json.dumps(archive_data, ensure_ascii=False, separators=(",", ":")) + "\n", encoding="utf-8")
    target.write_text(json.dumps(entries, indent=1, ensure_ascii=False) + "\n", encoding="utf-8")
    log(f"wrote {len(entries)} recent and {len(older)} archived training activities")
    return len(entries) + len(older)
