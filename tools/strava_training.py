"""Keep a rolling training feed and monthly activity history from the full Strava listing.

The files use a source-neutral activity model; everything Strava-specific is translated in compact() and
race_record(), so another source only has to produce the same rows:

  id, source, url           the activity at its source
  public, non_training      only public activities are written; non_training marks commutes, rides and walks
  name, date, time          local start date and time
  sport                     run, trail_run, virtual_run, ride, gravel_ride, swim, hike, strength, hiit, hyrox, ...
  run_type                  race, long or workout, for runs only and only when the source says so
  distance, elevation       metres
  moving, elapsed           seconds
  likes                     the source's appreciation count
  photos                    [{thumb, url}], with photos_checked and photo_count as import bookkeeping
races.json holds the race rows plus start [lat, lng] (rounded to 3 decimals).
"""
from __future__ import annotations

import json
import re
import time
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
PER_PAGE = 200
EXCLUDED = ("Walk", "Handcycle", "Velomobile")
PHOTO_FETCHES_PER_RUN = 400
PHOTO_BACKFILL_SECONDS = 50 * 60
# Read requests kept free in the 15-minute window and for the rest of the day's syncs.
READ_RESERVE = (15, 150)
SOURCE = "strava"
# Strava sport types with a neutral name of their own; any other type becomes snake_case ("GravelRide" -> "gravel_ride").
SPORTS = {"WeightTraining": "strength", "HighIntensityIntervalTraining": "hiit", "HybridRacing": "hyrox"}
RUN_TYPES = {1: "race", 2: "long", 3: "workout"}  # Strava's workout_type for runs


def read_quota(response):
    """Remaining (15-minute, daily) Strava read requests, or None without rate-limit headers."""
    try:
        limit = [int(x) for x in response.headers["X-ReadRateLimit-Limit"].split(",")]
        usage = [int(x) for x in response.headers["X-ReadRateLimit-Usage"].split(",")]
        return limit[0] - usage[0], limit[1] - usage[1]
    except (KeyError, ValueError, IndexError, AttributeError, TypeError):
        return None


def is_training(activity: Dict[str, Any]) -> bool:
    sport = str(activity.get("sport_type") or activity.get("type") or "")
    return not activity.get("commute") and "Ride" not in sport and sport not in EXCLUDED


def sport(activity: Dict[str, Any]) -> str:
    name = str(activity.get("sport_type") or activity.get("type") or "")
    return SPORTS.get(name) or re.sub(r"(?<!^)(?=[A-Z])", "_", name).lower()


def compact(activity: Dict[str, Any]) -> Dict[str, Any]:
    """One public Strava activity in the neutral model described at the top of this module."""
    start = str(activity.get("start_date_local") or activity.get("start_date"))
    aid = activity_id(activity)
    row = {
        "id": aid,
        "source": SOURCE,
        "url": f"https://www.strava.com/activities/{aid}",
        "public": True,
        "non_training": not is_training(activity),
        "name": str(activity.get("name") or ""),
        "date": start[:10],
        "time": start[11:16],
        "sport": sport(activity),
        "distance": round(activity.get("distance") or 0),
        "elevation": round(activity.get("total_elevation_gain") or 0),
        "moving": int(activity.get("moving_time") or 0),
        "elapsed": int(activity.get("elapsed_time") or 0),
        "likes": int(activity.get("kudos_count") or 0),
    }
    run_type = RUN_TYPES.get(int(activity.get("workout_type") or 0)) if row["sport"].endswith("run") else None
    if run_type:
        row["run_type"] = run_type
    return row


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


def fetch_photos(headers: Dict[str, str], activity: dict, quota: dict | None = None) -> list[dict]:
    # The photos endpoint returns the full set in one response; it does not paginate.
    def renditions(size):
        r = requests.get(f"{API_BASE}/activities/{activity_id(activity)}/photos", headers=headers, timeout=30,
                         params={"size": size, "photo_sources": "true"})
        r.raise_for_status()
        if quota is not None and (left := read_quota(r)):
            quota["left"] = left
        return {key: url for key, url in photo_renditions(r.json(), activity, size) if key}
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
                for r in json.loads(path.read_text()):
                    if r.get("photos_checked"):
                        # Files written before the neutral model called the count source_photo_count.
                        r.setdefault("photo_count", r.pop("source_photo_count", None))
                        prior[r["id"]] = r
    queue = []
    for e in entries:
        if e["id"] not in with_photos or e["id"] in recent_ids:
            continue
        old = prior.get(e["id"], {})
        count = with_photos[e["id"]]["total_photo_count"]
        if old.get("photo_count") == count and "photos" in old:
            e.update({k: old[k] for k in ("photos", "photos_checked", "photo_count")})
        if e.get("photos_checked") != today.isoformat():
            queue.append(e)
    queue.sort(key=lambda e: (e.get("photos_checked", ""), e["id"] not in race_ids))
    skipped = fetched = 0
    quota, started = {}, time.monotonic()
    for e in queue[:PHOTO_FETCHES_PER_RUN]:
        if time.monotonic() - started > PHOTO_BACKFILL_SECONDS:
            break
        # A gallery costs up to two reads; before the first response the quota is unknown.
        window, daily = (n - 2 for n in quota.get("left", (READ_RESERVE[0] + 2, READ_RESERVE[1] + 2)))
        if daily < READ_RESERVE[1]:
            log("Daily Strava read quota reserved; resuming the photo backfill on the next sync")
            break
        if window < READ_RESERVE[0]:
            # Strava resets the short window on quarter hours; keep using it instead of stopping.
            wait = 900 - time.time() % 900 + 5
            if time.monotonic() - started + wait > PHOTO_BACKFILL_SECONDS:
                break
            time.sleep(wait)
            quota.clear()
        try:
            photos = fetch_photos(headers, with_photos[e["id"]], quota)
        except requests.HTTPError as error:
            if error.response.status_code != 429:
                raise
            log("Strava photo quota reached; resuming the backfill on the next sync")
            break
        except ValueError:
            # One unreadable photo response must not block every other gallery; publish none for it.
            for key in ("photos", "photos_checked", "photo_count"):
                e.pop(key, None)
            skipped += 1
            continue
        e.update(photos=photos, photos_checked=today.isoformat(), photo_count=with_photos[e["id"]]["total_photo_count"])
        fetched += 1
    log(f"Checked {fetched} Strava photo galleries; {len(queue) - fetched - skipped} still queued")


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


def race_record(activity, row):
    """A race is its activity row plus the start point (rounded to about 100 m) and its photos."""
    start = activity.get("start_latlng") or []
    record = {k: v for k, v in row.items() if k not in ("public", "non_training", "photos_checked", "photo_count")}
    record["start"] = [round(float(x), 3) for x in start] if len(start) == 2 else None
    record["photos"] = row.get("photos", [])
    return record


def sync_training(token: str, repo_root: Path, log=print, *, today: date | None = None,
                  activities=None, recent_ids=frozenset(), previous_site=None, race_ids=frozenset()) -> int:
    today = today or datetime.now(timezone.utc).date()
    recent_from = today - timedelta(days=TRAINING_DAYS - 1)
    target = repo_root / "site" / "_data" / "training.json"
    archive = target.with_name("training_history.json")
    if activities is None:
        activities = fetch_since(token, 0)
    activities = [a for a in activities if is_public(a)]
    ordered = sorted((compact(a) for a in activities), key=lambda e: (e["date"], e["time"]), reverse=True)
    entries = [e for e in ordered if e["date"] >= recent_from.isoformat()]
    older = [e for e in ordered if e["date"] < recent_from.isoformat()]
    # Recent collection media is joined by Liquid only for the rolling feed.
    add_photos(token, activities, entries + older, recent_ids & {e["id"] for e in entries}, previous_site, race_ids, today, log)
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
    by_id = {activity_id(a): a for a in activities}
    races = [race_record(by_id[row["id"]], row) for row in ordered if row["id"] in race_ids]
    target.with_name("races.json").write_text(
        json.dumps(races, ensure_ascii=False, separators=(",", ":")) + "\n", encoding="utf-8")
    target.write_text(json.dumps(entries, indent=1, ensure_ascii=False) + "\n", encoding="utf-8")
    log(f"wrote {len(entries)} recent and {len(older)} archived training activities")
    return len(entries) + len(older)
