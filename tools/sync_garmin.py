"""Refresh an already reconciled Garmin site. Never bootstrap it from another provider."""
import json
import re
import shutil
import sys
from datetime import datetime, timezone
from pathlib import Path
from tempfile import TemporaryDirectory

import requests

if __package__:
    from . import fetch_garmin_activities as garmin
    from . import garmin_media
    from .collection_utils import replace_paths
else:
    import fetch_garmin_activities as garmin
    import garmin_media
    from collection_utils import replace_paths


OUTPUTS = ("_data/training.json", "_data/training_history.json", "_data/races.json", "training/history",
           "assets/race-tracks", "_data/routes")


def read_seed(site):
    # Keep the previous row only while waiting for a second confirmation of absence.
    links, photos, previous = [], {}, {}
    history = json.loads((site / "_data/training_history.json").read_text())
    months = sorted((site / "training/history").glob("????-??.json"))
    if sorted(history["months"]) != [p.stem for p in months]:
        raise garmin.ImportFailure("Incomplete activity archive")
    by_id = {}
    for path in [site / "_data/training.json", *months]:
        for row in json.loads(path.read_text()):
            match = re.fullmatch(r"https://connect\.garmin\.com/modern/activity/([1-9][0-9]*)", row["url"])
            if not match or row.get("source") != "garmin" or row.get("public") is not True:
                raise garmin.ImportFailure("A reviewed Garmin-only initial import is required")
            sid = garmin.identifier(row["id"])
            previous[sid] = row
            if path.stem != "training":
                by_id[sid] = path.stem
            track = (site / f"assets/race-tracks/{sid}.json").is_file()
            links.append(dict(garmin_id=match[1], site_id=sid, approved=True, track=track))
            for photo in row.get("photos", []):
                expected = re.escape(garmin.IMAGES + f"activities/{sid}/") + r"[0-9a-f]{32}\.webp"
                if not re.fullmatch(expected, photo["url"]) or photo["thumb"] != photo["url"]:
                    raise garmin.ImportFailure("Unexpected gallery source")
                photos.setdefault(sid, []).append(photo)
    if not links or by_id != history["by_id"]:
        raise garmin.ImportFailure("Empty or inconsistent activity archive")
    return dict(activities=links, all_owner_activities=True), photos, previous, history


def retain_unconfirmed(site, stage, previous, old_races, rows, races, pending, refresh):
    missing = previous.keys() - {row["id"] for row in rows}
    first_missing = missing - set(pending.get("activities", []))
    # An omitted classification is not an explicit change from race to training.
    unknown = old_races.keys() & refresh.unclassified
    if unknown:
        print(f"::warning::Keeping {len(unknown)} races with missing event type", file=sys.stderr)
        rows[:] = [row for row in rows if row["id"] not in unknown]
        for sid in unknown:
            refresh.media.pop(sid, None)
    keep = first_missing | unknown
    rows.extend(previous[sid] for sid in sorted(keep))
    races.extend(old_races[sid] for sid in sorted(keep & old_races.keys()))
    if keep:
        for records in (rows, races):
            records.sort(key=lambda row: (row["date"], row.get("time", "")), reverse=True)

    # A race changed to training is intentionally absent from races, not a missing activity.
    missing_routes = []
    for race in races:
        sid = race["id"]
        old = old_races.get(sid)
        if old is None:
            continue
        if sid not in keep:
            if race["start"] is not None or old["start"] is None:
                continue
            if sid not in refresh.uncertain_routes:
                if sid in pending.get("routes", []):
                    continue
                missing_routes.append(sid)
            race["start"] = old["start"]
        for directory in ("_data/routes", "assets/race-tracks"):
            path = Path(directory) / f"{sid}.json"
            if (site / path).is_file():
                (stage / directory).mkdir(parents=True, exist_ok=True)
                shutil.copyfile(site / path, stage / path)

    if first_missing or missing_routes:
        print(f"Awaiting confirmation: {len(first_missing)} missing activities, {len(missing_routes)} missing routes")
        return {"activities": sorted(first_missing), "routes": sorted(missing_routes)}
    return {}


def sync(root, today):
    site = root / "site"
    config, photos, previous, history = read_seed(site)
    pending = history.get("pending_removals", {})
    previous_races = {race["id"]: race for race in json.loads((site / "_data/races.json").read_text())}
    for race in previous_races.values():
        if race["id"] not in previous:
            raise garmin.ImportFailure("Race missing from the activity archive")
        if race.get("photos", []) != photos.get(race["id"], []):
            raise garmin.ImportFailure("Race gallery does not match the activity archive")
    with TemporaryDirectory(dir=root, prefix=".garmin-sync-") as work, requests.Session() as session:
        stage = Path(work) / "site"
        refresh = garmin.Refresh(activity_aliases=history.get("activity_aliases", {}))
        rows, races = garmin.fetch(session, config, today, use_ssm=True, photos=photos, stage=stage, refresh=refresh)
        for records in (rows, races):
            if any(row.get("photos", []) != photos.get(row["id"], []) for row in records):
                raise garmin.ImportFailure("Activity gallery changed during refresh")
        # An explicitly verified replacement must not coexist with the old row for one refresh.
        if refresh.activity_aliases:
            if any(row["id"] in refresh.activity_aliases for row in rows):
                raise garmin.ImportFailure("Replacement link conflicts with an existing session")
            for sid in refresh.activity_aliases.keys() & previous.keys():
                if (previous[sid]["url"].rsplit("/", 1)[1] not in garmin.HILL_ORIGINALS
                        or sid in photos or sid in previous_races):
                    raise garmin.ImportFailure("Unexpected session, gallery or race at a replacement link")
                del previous[sid]
        pending = retain_unconfirmed(site, stage, previous, previous_races, rows, races, pending, refresh)
        outputs = OUTPUTS
        try:
            garmin_media.refresh(site, stage, Path(work), session, refresh.media, rows, races, previous)
        except garmin_media.MEDIA_ERRORS as error:
            garmin_media.warn(error)
        else:
            outputs += (garmin_media.INVENTORY,)
        garmin.write_training(stage, rows, races, today, pending_removals=pending,
                              activity_aliases=refresh.activity_aliases)
        for directory in ("assets/race-tracks", "_data/routes"):
            (stage / directory).mkdir(parents=True, exist_ok=True)
            (stage / directory / ".gitkeep").touch()
        replace_paths([(stage / path, site / path) for path in outputs], Path(work))


def main():
    root = Path(__file__).resolve().parents[1]
    today = datetime.now(timezone.utc).date()
    try:
        try:
            sync(root, today)
        except garmin.ListingChanged as error:
            print(f"{error}. Retrying once with a fresh snapshot.", flush=True)
            sync(root, today)
    except garmin.ImportFailure as error:
        print(f"Garmin refresh stopped: {error}", file=sys.stderr)
        return 1
    except (OSError, ValueError, KeyError, TypeError, AttributeError, OverflowError) as error:
        print(f"Garmin refresh stopped ({type(error).__name__}); no provider data logged", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
