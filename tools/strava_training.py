"""Keep a rolling training feed and monthly activity history from the full Strava listing.

The files use a source-neutral activity model; everything Strava-specific is translated in compact() and
race_record(), so another source only has to produce the same rows:

  id, source, url           the activity at its source
  public, non_training      only public activities are written; non_training marks commutes, rides and walks
  commute                   true only when explicitly marked as a commute
  name, date, time          local start date and time
  sport                     run, trail_run, virtual_run, ride, gravel_ride, swim, hike, strength, hiit, hyrox, ...
  run_type                  race, long or workout, for runs only and only when the source says so
  distance, elevation       metres
  moving, elapsed           seconds
  likes                     the source's appreciation count
  description               the athlete's own text
  photos                    [{thumb, url}] links to the source's CDN, never copies
  checked, photo_count      import bookkeeping for description and photo refreshes
races.json holds the race rows, without description and bookkeeping, plus start [lat, lng] (rounded to 3 decimals).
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
    from .build_strength import MARKER as HEVY_MARKER
    from .strava_publication import READ_RESERVE, activity_id, is_public, record_quota
else:
    from build_strength import MARKER as HEVY_MARKER
    from strava_publication import READ_RESERVE, activity_id, is_public, record_quota

API_BASE = "https://www.strava.com/api/v3"
TRAINING_DAYS = 183
PER_PAGE = 200
EXCLUDED = ("Walk", "Handcycle", "Velomobile")
RECHECK_DAYS = 7
# Long enough to spend a whole day's read quota in one run (about 2.5 h at the 15-minute limit), since
# scheduled runs are sparse; the read reserve, not this budget, normally ends a backlog run.
DETAIL_BUDGET_SECONDS = 5 * 60 * 60
# Stop this long before the access token expires; the token is not renewed during a sync.
TOKEN_MARGIN_SECONDS = 5 * 60
# Allow urgent gallery checks to use part of the daily reserve, leaving about two full listings.
RACE_DAILY_RESERVE = 50
RACE_GALLERY, RECENT, BACKFILL, RECHECK = range(4)
SOURCE = "strava"
# Strava sport types with a neutral name of their own; any other type becomes snake_case ("GravelRide" -> "gravel_ride").
SPORTS = {"WeightTraining": "strength", "HighIntensityIntervalTraining": "hiit", "HybridRacing": "hyrox"}
RUN_TYPES = {1: "race", 2: "long", 3: "workout"}  # Strava's workout_type for runs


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
    if activity.get("commute") is True:
        row["commute"] = True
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
        record_quota(r, quota)
        return {key: url for key, url in photo_renditions(r.json(), activity, size) if key}
    thumbs = renditions(400)
    large = renditions(5000) if thumbs else {}
    return [{"thumb": thumb, "url": large[key]} for key, thumb in thumbs.items() if key in large]


class AudienceRevoked(RuntimeError):
    """An activity stopped being public during the sync; the staged export must not be published."""


def fetch_description(headers: Dict[str, str], activity: dict, quota: dict | None = None) -> str:
    """The activity's public description; the listing does not include it."""
    r = requests.get(f"{API_BASE}/activities/{activity_id(activity)}", headers=headers, timeout=30)
    r.raise_for_status()
    record_quota(r, quota)
    detail = r.json()
    if not isinstance(detail, dict):
        raise ValueError("Unexpected Strava activity")
    if not is_public(detail):
        raise AudienceRevoked(f"Strava activity {activity_id(activity)} is no longer public; retry the sync")
    return str(detail.get("description") or "").strip()


def is_hevy(row):
    return row["sport"] in ("strength", "workout") and bool(HEVY_MARKER.search(row.get("description", "")))


def add_details(token, activities, rows, previous_site, race_ids, today, log, token_expires_at=None, quota=None,
                refresh_routes=None):
    """Add descriptions and photo links, which the listing lacks, reusing earlier imports where possible.

    Descriptions and photos are refreshed every sync for the last RECHECK_DAYS and otherwise fetched once, or
    again when the photo count changes. Race galleries precede the rest of the backlog; spare quota then
    rechecks the oldest activities so later edits arrive too.
    """
    headers = {"Authorization": f"Bearer {token}", "Accept": "application/json"}
    by_id = {activity_id(a): a for a in activities}
    prior = {}
    if previous_site:
        for path in [previous_site / "_data/training.json", *(previous_site / "training/history").glob("????-??.json")]:
            if path.exists():
                for r in json.loads(path.read_text()):
                    # Files written before the neutral model called the count source_photo_count.
                    r.setdefault("photo_count", r.pop("source_photo_count", None))
                    prior[r["id"]] = r
    recent_from = (today - timedelta(days=RECHECK_DAYS)).isoformat()
    queue = []
    for row in rows:
        old = prior.get(row["id"], {})
        row.update({k: old[k] for k in ("description", "checked") if k in old})
        count = by_id[row["id"]].get("total_photo_count") or 0
        race = row["id"] in race_ids
        # Strava can report zero even for a populated gallery. Verify races and apparent removals
        # against the photos endpoint; a cached [] distinguishes a verified empty race from a gap.
        check_gallery = bool(count) or race or is_hevy(row) or bool(old.get("photos"))
        changed = check_gallery and (old.get("photo_count") != count or "photos" not in old)
        if check_gallery and not changed:
            row.update(photos=old["photos"], photo_count=count)
        describe = "description" not in row
        # Repair race galleries before recurring refreshes, then backfill and finally rotate old checks.
        if race and changed:
            rank = RACE_GALLERY
        elif row["date"] >= recent_from:
            rank = RECENT
        else:
            rank = BACKFILL if describe or changed else RECHECK
        # Rechecks refetch the gallery too, since a replaced photo leaves the count unchanged.
        photos = check_gallery and (changed or rank != BACKFILL)
        checked = row.get("checked", "")
        priority = (not race, checked) if rank == BACKFILL else (checked, not race)
        queue.append((rank, priority, row, photos))
    queue.sort(key=lambda q: q[:2])
    done = skipped = 0
    if quota is None:
        quota = {}
    started = time.monotonic()
    deadline = started + DETAIL_BUDGET_SECONDS
    if token_expires_at:
        deadline = min(deadline, started + token_expires_at - time.time() - TOKEN_MARGIN_SECONDS)
    quota["deadline"] = deadline
    for rank, _, row, photos in queue:
        # Refresh routes after urgent galleries, but before a long backfill can exhaust the budget.
        if rank != RACE_GALLERY and refresh_routes:
            refresh_routes()
            refresh_routes = None
            if quota.get("blocked"):
                break
        # Reserve both renditions before the detail request can reveal a Hevy workout.
        strength = row["sport"] in ("strength", "workout")
        cost = 3 if photos or strength else 1
        reserve = RACE_DAILY_RESERVE if rank == RACE_GALLERY else READ_RESERVE[1]
        window, daily = quota.get("left", (READ_RESERVE[0] + cost, reserve + cost))
        if daily - cost < reserve:
            log(f"Stopping detail sync: {daily} daily reads left, {cost} needed, {reserve} reserved")
            break
        if time.monotonic() >= deadline:
            log("Stopping detail sync: time budget or token deadline reached")
            break
        if window - cost < READ_RESERVE[0]:
            # Strava resets the short window on quarter hours; wait for it only for new or changed activities.
            wait = 900 - time.time() % 900 + 5
            if rank == RECHECK or time.monotonic() + wait > deadline:
                log(f"Stopping detail sync: {window} reads left in the current 15-minute window")
                break
            time.sleep(wait)
            quota["left"] = (quota.get("window_limit", READ_RESERVE[0] + cost), daily)
        activity = by_id[row["id"]]
        try:
            row["description"] = fetch_description(headers, activity, quota)
            count = activity.get("total_photo_count") or 0
            if photos or (not count and is_hevy(row)):
                row.update(photos=fetch_photos(headers, activity, quota), photo_count=count)
            if not count and not row.get("photos") and row["id"] not in race_ids and not is_hevy(row):
                row.pop("photos", None)
                row.pop("photo_count", None)
        except requests.HTTPError as error:
            if error.response.status_code != 429:
                raise
            quota["blocked"] = True
            log("Stopping detail sync: Strava returned HTTP 429")
            break
        except ValueError:
            # One unreadable response must not block the others; publish no photos for it.
            row.pop("photos", None)
            row.pop("photo_count", None)
            skipped += 1
            continue
        row["checked"] = today.isoformat()
        done += 1
    if refresh_routes:
        # Even an empty or interrupted queue must reconcile cached tracks and remove revoked ones.
        refresh_routes()
    pending = sum(1 for q in queue if q[0] != RECHECK) - done - skipped
    log(f"Checked {done} Strava activities for descriptions and photos; {max(pending, 0)} new or changed still queued")
    races = [row for row in rows if row["id"] in race_ids]
    galleries = sum(bool(row.get("photos")) for row in races)
    unverified = sum("photos" not in row for row in races)
    log(f"Race galleries: {galleries} with photos, {len(races) - galleries - unverified} verified empty, "
        f"{unverified} awaiting verification")


def fetch_since(token: str, after: int, log=None, quota=None) -> List[Dict[str, Any]]:
    headers = {"Authorization": f"Bearer {token}", "Accept": "application/json"}
    items: List[Dict[str, Any]] = []
    seen = set()
    before = int(datetime.now(timezone.utc).timestamp()) + 1
    page = 1
    skipped: Dict[str, int] = {}
    while True:
        r = requests.get(f"{API_BASE}/athlete/activities", headers=headers, timeout=30,
                         params={"after": after, "before": before, "per_page": PER_PAGE, "page": page})
        if r.status_code != 200:
            raise RuntimeError(f"activities returned {r.status_code}")
        record_quota(r, quota)
        batch = r.json()
        if not isinstance(batch, list) or not all(isinstance(a, dict) for a in batch):
            raise RuntimeError("Unexpected Strava activity page")
        if not batch:
            if skipped and log:
                log("Skipped non-public Strava activities: " + ", ".join(f"{k}: {v}" for k, v in sorted(skipped.items())))
            return items
        for a in batch:
            aid = activity_id(a)
            if aid in seen:
                raise RuntimeError("Activity listing changed during pagination; retry the sync")
            seen.add(aid)
            if is_public(a):
                items.append(a)
            else:
                key = f"{str(a.get('start_date', ''))[:4] or '?'} {a.get('visibility') or ('only_me' if a.get('private') else '?')}"
                skipped[key] = skipped.get(key, 0) + 1
        page += 1


def race_record(activity, row):
    """A race is its activity row plus the start point (rounded to about 100 m) and its photos."""
    start = activity.get("start_latlng") or []
    record = {k: v for k, v in row.items() if k not in ("public", "non_training", "description", "checked", "photo_count")}
    record["start"] = [round(float(x), 3) for x in start] if len(start) == 2 else None
    record["photos"] = row.get("photos", [])
    return record


def sync_training(token: str, repo_root: Path, log=print, *, today: date | None = None,
                  activities=None, previous_site=None, race_ids=frozenset(), token_expires_at=None, quota=None,
                  refresh_routes=None) -> int:
    today = today or datetime.now(timezone.utc).date()
    recent_from = today - timedelta(days=TRAINING_DAYS - 1)
    target = repo_root / "site" / "_data" / "training.json"
    archive = target.with_name("training_history.json")
    if activities is None:
        quota = {}
        activities = fetch_since(token, 0, log, quota)
    activities = [a for a in activities if is_public(a)]
    ordered = sorted((compact(a) for a in activities), key=lambda e: (e["date"], e["time"]), reverse=True)
    entries = [e for e in ordered if e["date"] >= recent_from.isoformat()]
    older = [e for e in ordered if e["date"] < recent_from.isoformat()]
    add_details(token, activities, entries + older, previous_site, race_ids, today, log, token_expires_at,
                quota, refresh_routes)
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
