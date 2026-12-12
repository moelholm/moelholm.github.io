#!/usr/bin/env python3
"""Reconcile the recent collection, training history, media and opted-in race tracks."""
from __future__ import annotations

import json
import os
import re
import sys
from pathlib import Path
from tempfile import TemporaryDirectory

import requests

if __package__:
    from .collection_utils import AtomicDirWriter, iso_utc, replace_paths, write_meta_file
    from .strava_publication import activity_id, is_public
    from .strava_routes import sync_routes
    from .strava_training import API_BASE, fetch_since, photo_renditions, sync_training
else:
    from collection_utils import AtomicDirWriter, iso_utc, replace_paths, write_meta_file
    from strava_publication import activity_id, is_public
    from strava_routes import sync_routes
    from strava_training import API_BASE, fetch_since, photo_renditions, sync_training

LIMIT = int(os.environ.get("STRAVA_LIMIT", "10"))
PHOTO_MAX = int(os.environ.get("STRAVA_PHOTO_MAX", "6"))
OUTPUTS = ("blog_collections/_activities", "assets/activities_media", "_data/training.json",
           "_data/training_history.json", "training/history", "assets/race-tracks", "_data/routes")


def fetch_activity_detail(token, aid):
    r = requests.get(f"{API_BASE}/activities/{aid}", headers={"Authorization": f"Bearer {token}"}, timeout=30)
    if r.status_code in (403, 404, 410):
        return None
    r.raise_for_status()
    data = r.json()
    if not isinstance(data, dict) or activity_id(data) != aid:
        raise RuntimeError("Unexpected Strava detail response")
    return data


def fetch_media(token, activity, name):
    aid = activity_id(activity)
    def renditions(size):
        response = requests.get(f"{API_BASE}/activities/{aid}/photos", headers={"Authorization": f"Bearer {token}"},
                                params={"size": size, "per_page": 50, "photo_sources": "true"}, timeout=30)
        response.raise_for_status()
        items = response.json()
        links = {key: url for key, url in photo_renditions(items, activity, size) if key}
        print(f"Strava photo metadata ({size}px): {len(items)} returned, {len(links)} eligible")
        return links

    thumbs = renditions(400)
    if not thumbs:
        return []
    large = renditions(5000)
    return [{"thumb": thumb, "url": large[key], "alt": name}
            for key, thumb in thumbs.items() if key in large][:PHOTO_MAX]


def write_activity(token, writer, activity):
    aid = activity_id(activity)
    date = iso_utc(activity["start_date"])
    name = str(activity.get("name") or "")
    data = {"id": aid, "visibility": "everyone", "date": date.isoformat(), "name": name,
            "sport_type": activity.get("sport_type") or activity.get("type") or "",
            "distance_m": activity.get("distance", 0), "elevation_gain_m": activity.get("total_elevation_gain", 0),
            "moving_time_s": activity.get("moving_time", 0), "elapsed_time_s": activity.get("elapsed_time", 0),
            "remote_url": f"https://www.strava.com/activities/{aid}", "kudos_count": activity.get("kudos_count", 0),
            "description": str(activity.get("description") or "").strip()}
    if activity.get("total_photo_count"):
        data["media"] = fetch_media(token, activity, name)
    # JSON values are valid YAML, including arbitrary multiline text and punctuation.
    def yaml_value(value):
        return re.sub(r"[\x7f-\x9f\u2028\u2029]", lambda m: f"\\u{ord(m[0]):04x}",
                      json.dumps(value, ensure_ascii=False))
    lines = ["---", *(f"{k}: {yaml_value(v)}" for k, v in data.items()), "---", ""]
    (writer.tmp_dir / f"{date.date().isoformat()}-{aid}.md").write_text("\n".join(lines), encoding="utf-8")
    writer.increment()


def sync(token, root):
    # Exhaust pagination even across short pages. The same fresh audience snapshot
    # governs recent entries, archive reconciliation and all GPS lookups.
    activities = [a for a in fetch_since(token, 0) if is_public(a)]
    with TemporaryDirectory(dir=root, prefix=".strava-sync-") as work:
        stage = Path(work)
        writer = AtomicDirWriter("strava", "_activities", stage / "site", "activities_media")
        writer.prepare()
        recent, denied = set(), set()
        for summary in activities:
            if len(recent) >= LIMIT:
                break
            if str(summary.get("sport_type") or summary.get("type") or "").lower() == "walk":
                continue
            aid = activity_id(summary)
            detail = fetch_activity_detail(token, aid)
            if not is_public(detail):
                denied.add(aid)
                continue
            write_activity(token, writer, {**summary, **detail})
            recent.add(aid)
        write_meta_file(writer)
        writer.finalize(allow_empty=True)
        approved = [a for a in activities if activity_id(a) not in denied]
        sync_training(token, stage, activities=approved, recent_ids=recent)
        sync_routes(root, approved, output_root=stage)
        for directory in ("assets/activities_media", "assets/race-tracks", "_data/routes"):
            (stage / "site" / directory / ".gitkeep").touch()
        replace_paths([(stage / "site" / p, root / "site" / p) for p in OUTPUTS], stage)


def main():
    token = os.environ.get("STRAVA_ACCESS_TOKEN")
    if not token:
        print("STRAVA_ACCESS_TOKEN is required", file=sys.stderr)
        return 2
    try:
        sync(token, Path(__file__).resolve().parents[1])
    except (OSError, ValueError, KeyError, TypeError, RuntimeError) as error:
        # A CDN URL or provider response can contain identifying details.
        print(f"Strava sync failed ({type(error).__name__}); not publishing.", file=sys.stderr)
        return 3
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
