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


def fetch_photos(headers: Dict[str, str], activity: dict) -> list[dict]:
    def renditions(size):
        links, page, last_page = {}, 1, None
        while True:
            r = requests.get(f"{API_BASE}/activities/{activity_id(activity)}/photos", headers=headers, timeout=30,
                             params={"size": size, "per_page": 50, "page": page, "photo_sources": "true"})
            r.raise_for_status()
            items = r.json()
            if items == last_page:
                raise ValueError("Repeated Strava photo page")
            last_page = items
            batch = {key: url for key, url in photo_renditions(items, activity, size) if key}
            if batch.keys() & links.keys():
                raise ValueError("Repeated Strava photo page")
            links.update(batch)
            if len(items) < 50:
                return links
            page += 1
    thumbs = renditions(400)
    large = renditions(5000) if thumbs else {}
    return [{"thumb": thumb, "url": large[key]} for key, thumb in thumbs.items() if key in large]


def add_photos(token, activities, entries, recent_ids, previous_site, race_ids, today, log):
    """Recheck the public parent every sync; rotate the photo budget across the whole history."""
    headers = {"Authorization": f"Bearer {token}", "Accept": "application/json"}
    with_photos = {activity_id(a): a for a in activities if a.get("total_photo_count")}
    prior = {}
    if previous_site:
        for path in [previous_site / "_data/training.json", *(previous_site / "training/history").glob("????-??.json")]:
            if path.exists():
                prior.update({r["id"]: r for r in json.loads(path.read_text()) if r.get("photos_checked")})
    queue = []
    for e in entries:
        if e["id"] not in with_photos or e["id"] in recent_ids:
            continue
        old = prior.get(e["id"], {})
        count = with_photos[e["id"]]["total_photo_count"]
        if old.get("source_photo_count") == count and old["photos_checked"] >= (today - timedelta(days=2)).isoformat():
            e.update({k: old[k] for k in ("photos", "photos_checked", "source_photo_count")})
        if e.get("photos_checked") != today.isoformat():
            queue.append(e)
    queue.sort(key=lambda e: (e.get("photos_checked", ""), e["id"] not in race_ids))
    for e in queue[:PHOTO_FETCHES_PER_RUN]:
        try:
            photos = fetch_photos(headers, with_photos[e["id"]])
        except requests.HTTPError as error:
            if error.response.status_code != 429:
                raise
            log("Strava photo quota reached; resuming the backfill on the next sync")
            break
        e.update(photos=photos, photos_checked=today.isoformat(), source_photo_count=with_photos[e["id"]]["total_photo_count"])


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
                  activities=None, recent_ids=frozenset(), previous_site=None, race_ids=frozenset()) -> int:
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
    older = [e for e in ordered if HISTORY_START.isoformat() <= e["date"] < recent_from.isoformat()]
    add_photos(token, activities, entries + older, recent_ids, previous_site, race_ids, today, log)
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
