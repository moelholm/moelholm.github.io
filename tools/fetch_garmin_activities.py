#!/usr/bin/env python3
"""Create a private comparison snapshot from Garmin Connect Personal API."""
import argparse
import json
import math
import os
import re
import subprocess
import sys
import unicodedata
from dataclasses import dataclass, field
from datetime import datetime, timezone
from pathlib import Path
from tempfile import TemporaryDirectory
from urllib.parse import urlsplit

import requests
from requests.adapters import HTTPAdapter
from urllib3.util.retry import Retry

if __package__:
    from . import garmin_routes
    from .build_strength import build, strength_digest
    from .training_cache import write_training
else:
    import garmin_routes
    from build_strength import build, strength_digest
    from training_cache import write_training


GARMIN = "https://personal.connectapi.garmin.com"
IMAGES = "https://moelholm-images.pages.dev/"
SPORTS = {
    "running": "run", "street_running": "run", "treadmill_running": "run", "indoor_running": "run", "track_running": "run",
    "trail_running": "trail_run", "virtual_running": "virtual_run", "walking": "walk", "hiking": "hike",
    "cycling": "ride", "road_biking": "ride", "mountain_biking": "mountain_bike_ride",
    "gravel_cycling": "gravel_ride", "indoor_cycling": "virtual_ride", "virtual_cycling": "virtual_ride",
    "swimming": "swim", "lap_swimming": "swim", "open_water_swimming": "swim",
    "strength_training": "strength", "fitness_equipment": "workout", "hiit": "hiit",
}


class ImportFailure(RuntimeError):
    """Only use messages safe to show without provider data."""


class ListingChanged(ImportFailure):
    """A concurrent edit invalidated the snapshot before publication."""


@dataclass
class Refresh:
    """Scheduled observations only; never serialize headers or raw Garmin data."""
    media: dict = field(default_factory=dict)
    unclassified: set = field(default_factory=set)
    uncertain_routes: set = field(default_factory=set)


def ssm_key(client):
    prefix = os.environ.get("AWS_SSM_APP_PATH", "").strip().strip("/")
    if not prefix:
        raise ImportFailure("AWS_SSM_APP_PATH is required in SSM mode")

    result = client.get_parameter(Name=f"/{prefix}/GARMIN_API_KEY", WithDecryption=True)
    return result["Parameter"]["Value"].strip()


def api_key(use_ssm):
    if not use_ssm:
        return os.getenv("GARMIN_PERSONAL_API_KEY")

    import boto3
    from botocore.exceptions import BotoCoreError, ClientError

    try:
        return ssm_key(boto3.client("ssm"))
    except (BotoCoreError, ClientError):
        raise ImportFailure("Cannot read Garmin API key from AWS Parameter Store") from None


def request(session, method, url, headers, params=None, *, stream=False):
    response = session.request(method, url, headers=headers, params=params, timeout=30, allow_redirects=False,
                               stream=stream)
    if response.status_code != 200:
        response.close()
        raise ImportFailure(f"Garmin returned HTTP {response.status_code}; retry the full snapshot later")
    return response


def authenticate(session, use_ssm):
    session.trust_env = False
    retries = Retry(total=3, allowed_methods={"GET"}, status_forcelist=(429, 502, 503, 504),
                    backoff_factor=2, raise_on_status=False)
    session.mount(GARMIN + "/", HTTPAdapter(max_retries=retries))
    garmin_key = api_key(use_ssm)
    if not garmin_key:
        raise ImportFailure("Missing Garmin API key")
    token = request(session, "POST", GARMIN + "/personalapitoken-service/personal-api/personal-api-key/token",
                    {"Authorization": f"ApiKey {garmin_key}"}).text.strip()
    if not token:
        raise ImportFailure("Empty Garmin token")
    return {"Authorization": f"Bearer {token}", "Accept": "application/json"}


def identifier(value):
    if not re.fullmatch(r"[1-9][0-9]*", str(value)):
        raise ImportFailure("Invalid activity or owner identifier")
    return str(value)


def approved_links(config, *, allow_empty=False):
    links, sites = {}, set()
    for link in config["activities"]:
        if link.get("approved") is not True:
            continue
        garmin = identifier(link["garmin_id"])
        site = identifier(link["site_id"])
        if int(site) >= 2**53 or garmin in links or site in sites:
            raise ImportFailure("Unsafe or conflicting activity mapping")
        if link.get("hevy_id") is not None:
            raise ImportFailure("Direct Hevy links are obsolete; review the Garmin description instead")
        sites.add(site)
        links[garmin] = link
    if not links and not allow_empty:
        raise ImportFailure("No approved Garmin mappings")
    return links


def owner_links(items, existing, reserved=()):
    """Keep historical site IDs, using the Garmin ID for new owner activities."""
    reserved = set(reserved) | {str(link["site_id"]) for link in existing.values()}
    links = {}
    for key, item in items.items():
        if item is None:
            continue
        link = existing.get(key)
        if link is None:
            if key in reserved or int(key) >= 2**53:
                raise ImportFailure("Unsafe or conflicting new activity ID")
            link = {"site_id": key}
        links[key] = dict(link, description=True)
    if not links:
        raise ImportFailure("No activities for the configured Garmin owner")
    return links


def listing(session, headers, owner, today):
    items = {}
    while True:
        params = {"start": len(items), "limit": 99, "endDate": today.isoformat(), "excludeChildren": "true"}
        page = request(session, "GET", GARMIN + "/activitylist-service/activities/search/activities",
                       headers, params).json()
        if not isinstance(page, list):
            raise ImportFailure("Invalid Garmin activity page")
        if not page:
            return items
        for item in page:
            key = identifier(item["activityId"])
            if key in items:
                raise ListingChanged("Garmin listing changed during pagination")
            eligible = item.get("parentId") is None and (owner is None or str(item.get("ownerId")) == owner)
            # Compare only stable fields. Signed avatar URLs can change between pages.
            fields = ("activityId", "ownerId", "startTimeLocal", "activityType", "eventType", "numberOfActivityLikes",
                      "activityName", "description", "duration", "distance", "elevationGain", "movingDuration",
                      "elapsedDuration", "hasImages", "hasPolyline")
            items[key] = {k: item[k] for k in fields if k in item} if eligible else None


def owner_from_history(items, links):
    overlap = items.keys() & links.keys()
    if not overlap or any(items[key] is None for key in overlap):
        raise ImportFailure("Cannot verify owner from historical activities")
    owners = {identifier(items[key].get("ownerId")) for key in overlap}
    if len(owners) != 1:
        raise ImportFailure("Expected one Garmin owner across all historical activities")
    return owners.pop()


def measurement(value, *, default=None):
    if value is None and default is not None:
        return default
    if type(value) not in (int, float) or not math.isfinite(value) or value < 0:
        raise ImportFailure("Invalid activity measurement")
    return value


def galleries(lines):
    photos = {}
    for line in lines:
        photo = json.loads(line)
        if photo["status"] != "verified" or photo["duplicate_of"] is not None:
            continue
        site = identifier(photo["site_id"])
        position = photo["position"]
        path = photo["path"]
        if (not photo["deployment_id"] or not photo["verified_at"]
                or not re.fullmatch("[a-f0-9]{64}", photo["version"])
                or not re.fullmatch("[a-f0-9]{64}", photo["webp_sha256"])
                or type(photo["bytes"]) is not int or photo["bytes"] <= 0
                or path != f"activities/{site}/{photo['version'][:32]}.webp"
                or type(position) is not int or position < 1 or position in photos.get(site, {})):
            raise ImportFailure("Invalid Cloudflare gallery entry")
        photos.setdefault(site, {})[position] = {"url": IMAGES + path, "thumb": IMAGES + path}
    return {site: [items[key] for key in sorted(items)] for site, items in photos.items()}


RUN_TAGS = {"longrun": "long", "workout": "workout"}
RACE_LINKS = {"result": "results", "results": "results",
              "race": "website", "url": "website", "info": "website", "website": "website"}
RACE_TAGS = set(RACE_LINKS) | {"position", "place", "official", "distance"}


def description_tags(description):
    text = unicodedata.normalize("NFC", description).lower()
    # Require a separate word starting with a letter, not a URL fragment or finish position.
    return list(dict.fromkeys(re.findall(r"(?<!\S)#([^\W\d_]\w*(?:-\w+)*)", text)))


def race_link(url):
    pairs = {")": "(", "]": "[", "}": "{", ">": "<"}
    url = url.lstrip("(<[{\"'")
    while url and (url[-1] in ".,;:!?\"'" or url[-1] in pairs and url.count(url[-1]) > url.count(pairs[url[-1]])):
        url = url[:-1]
    try:
        parsed = urlsplit(url)
        host = parsed.hostname
        parsed.port
    except ValueError:
        return None
    if (parsed.scheme != "https" or not host or "." not in host or parsed.username is not None
            or parsed.password is not None or len(url) > 500):
        return None
    return url


def race_info(description):
    """Race facts from tags in the notes, and the notes without the valid tags."""
    text = unicodedata.normalize("NFC", description)
    info, invalid, spans = {}, [], []
    for match in re.finditer(r"(?<!\S)#([A-Za-z]+)(?![\w-])[ \t]*:?[ \t]*((?!#)(?:(?!\s#)[^\n])*)", text):
        tag = match[1].lower()
        if tag not in RACE_TAGS:
            continue
        value = match[2].strip()
        used = len(value)
        if tag in RACE_LINKS:
            key = RACE_LINKS[tag]
            url = race_link(value.split()[0]) if value else None
            result = url and {key: url}
            used = len(value.split()[0]) if value else 0
        elif tag in ("position", "place"):
            m = re.match(r"(\d+)(?:st|nd|rd|th)?\s*(?:of|/)\s*(\d+)(?!\S)", value, re.I)
            result = m and 0 < int(m[1]) <= int(m[2]) and {"position": f"{int(m[1])} of {int(m[2])}"}
            used = m and m.end()
        elif tag == "official":
            m = (re.match(r"(\d+):([0-5]\d):([0-5]\d)(?!\S)", value)
                 or re.match(r"(\d+)h\s*([0-5]?\d)m\s*([0-5]?\d)s(?!\S)", value, re.I))
            result = m and any(int(x) for x in m.groups()) and {"duration": f"{int(m[1])}h{int(m[2]):02d}m{int(m[3]):02d}s"}
            used = m and m.end()
        else:
            m = re.fullmatch(r"(\d+(?:[.,]\d+)?)(?:\s*km)?", value, re.I)
            km = m and float(m[1].replace(",", "."))
            result = km and 0 < km < 10000 and {"distance": km}
        if result:
            for key, val in result.items():
                info.setdefault(key, val)
            spans.append((match.start(), match.start(2) + used))
        else:
            invalid.append(tag)
    for tag in dict.fromkeys(invalid):
        print(f"::warning::Ignoring race tag #{tag} without a valid value", file=sys.stderr)
    return info, without_spans(text, spans) if spans else description


def without_spans(text, spans):
    """Remove the spans and tidy the spacing and blank lines they leave behind."""
    for start, end in reversed(spans):
        text = text[:start] + "\0" + text[end:]
    lines = []
    for line in text.split("\n"):
        if "\0" in line:
            line = re.sub(r"[ \t]*(?:\0[ \t]*)+", " ", line).strip()
            if not line:
                continue
        lines.append(line.rstrip())
    return re.sub(r"\n{3,}", "\n\n", "\n".join(lines)).strip()


def run_type(event, tags):
    if event == "race":
        return "race"
    markers = [RUN_TAGS[tag] for tag in tags if tag in RUN_TAGS]
    if len(markers) > 1:
        print("::warning::Conflicting Garmin run tags; using Easy run", file=sys.stderr)
        return "easy"
    return markers[0] if markers else "easy"


def compact(item, detail, link, photos):
    kind = item["activityType"]["typeKey"]
    event = (item.get("eventType") or {}).get("typeKey")
    if detail is not None:
        if (detail["activityId"] != item["activityId"] or detail.get("userProfileId") != item["ownerId"]
                or detail.get("parentId") is not None):
            raise ImportFailure("Garmin activity identity or ownership not confirmed")
        if kind != detail["activityTypeDTO"]["typeKey"] or event != (detail.get("eventTypeDTO") or {}).get("typeKey"):
            raise ImportFailure("Garmin activity classification changed during sync")
    activity = item if detail is None else detail
    summary = item if detail is None else detail["summaryDTO"]
    start = datetime.fromisoformat(summary["startTimeLocal"])
    if start.replace(microsecond=0) != datetime.fromisoformat(item["startTimeLocal"]).replace(microsecond=0):
        raise ImportFailure("Inconsistent Garmin local start time")
    sport = SPORTS.get(kind, kind)
    if not re.fullmatch("[a-z0-9_]+", sport):
        raise ImportFailure("Invalid Garmin sport")
    if not isinstance(activity.get("activityName"), str):
        raise ImportFailure("Missing Garmin activity name")
    site = identifier(link["site_id"])
    elapsed = summary.get("elapsedDuration")
    if elapsed is None:
        elapsed = item.get("elapsedDuration")
    if elapsed is None:
        raise ImportFailure("Missing Garmin elapsed time")
    moving = summary.get("movingDuration")
    if moving is None:
        moving = item.get("movingDuration")
    commute = event in ("transportation", "commuting")
    # "public" is the site's publication flag, independent of Garmin Connect sharing.
    row = {
        "id": site, "source": "garmin", "public": True,
        "url": f"https://connect.garmin.com/modern/activity/{item['activityId']}",
        "name": activity["activityName"], "date": start.date().isoformat(), "time": start.strftime("%H:%M"),
        "sport": sport, "non_training": sport == "walk" or sport.endswith("ride") or commute,
        "distance": round(measurement(summary.get("distance"), default=0)),
        "elevation": round(measurement(summary.get("elevationGain"), default=0)),
        "moving": round(measurement(moving)) if moving is not None else None,
        "elapsed": round(measurement(elapsed)),
        "likes": int(measurement(item.get("numberOfActivityLikes"), default=0)),
    }
    if commute:
        row["commute"] = True
    if link.get("description") is True:
        row["description"] = (activity.get("description") or "").strip()
        if digest := strength_digest(row):
            row["strength_digest"] = digest
    tags = description_tags(row.get("description", ""))
    if free_tags := [tag for tag in tags if tag not in RUN_TAGS and tag not in RACE_TAGS]:
        row["tags"] = free_tags
    if sport.endswith("run"):
        row["run_type"] = run_type(event, tags)
    if event == "race" and row.get("description"):
        info, row["description"] = race_info(row["description"])
        if info:
            row["race_info"] = info
    if site in photos:
        row["photos"] = photos[site]
    return row


def race_route(session, headers, key, race, detail, link, stage, *, has_polyline=None):
    """Return whether the recording or its absence was confirmed."""
    meta = detail.get("metadataDTO") or {}
    record = {"track": False, "elevation": race["elevation"]}
    confirmed = has_polyline is False or meta.get("trimmed") is True
    # An uploaded FIT can be marked manual even when Garmin reports both GPS endpoints.
    uploaded_fit = ((meta.get("fileFormat") or {}).get("formatKey") == "fit"
                    and (detail.get("accessControlRuleDTO") or {}).get("typeKey") == "public"
                    and all(detail["summaryDTO"].get(field) is not None for field in
                            ("startLatitude", "startLongitude", "endLatitude", "endLongitude")))
    if (race["sport"] in ("run", "trail_run", "virtual_run")
            and meta.get("trimmed") is False and has_polyline is not False
            and (not meta.get("manualActivity") or uploaded_fit)):
        url = GARMIN + "/download-service/files/activity/" + key
        response = request(session, "GET", url, dict(headers, Accept="application/x-zip-compressed"), stream=True)
        try:
            data = bytearray()
            for chunk in response.iter_content(65536):
                data.extend(chunk)
                if len(data) > garmin_routes.MAX_FILE_BYTES:
                    raise ImportFailure("Oversized Garmin race archive")
        finally:
            response.close()
        try:
            track, profile = garmin_routes.decode(data, detail)
            confirmed = True
        except (ValueError, KeyError, TypeError, OverflowError) as error:
            print(f"Race route unavailable: unsupported Garmin recording ({type(error).__name__})", file=sys.stderr)
            track, profile = None, []
        if track:
            record["track"] = True
            race["start"] = track["points"][0][:2]
            tracks = stage / "assets/race-tracks"
            tracks.mkdir(parents=True, exist_ok=True)
            (tracks / f"{race['id']}.json").write_text(json.dumps(track, separators=(",", ":"), allow_nan=False))
        if profile:
            record["altitude"] = profile
    routes = stage / "_data/routes"
    routes.mkdir(parents=True, exist_ok=True)
    (routes / f"{race['id']}.json").write_text(json.dumps(record, allow_nan=False))
    return confirmed


def fetch(session, config, today, *, use_ssm=False, photos=None, stage=None, refresh=None):
    include_all = config.get("all_owner_activities") is True
    owner = identifier(config["owner_id"]) if "owner_id" in config or not include_all else None
    links = approved_links(config, allow_empty=include_all and owner is not None)
    headers = authenticate(session, use_ssm)
    items = listing(session, headers, owner, today)
    if owner is None:
        owner = owner_from_history(items, links)
        for key, item in items.items():
            if item is not None and str(item.get("ownerId")) != owner:
                items[key] = None
    if include_all:
        if refresh is None and links.keys() - items.keys():
            raise ImportFailure("Mapped Garmin activity missing; reconcile mappings")
        if any(items[key] is None for key in links.keys() & items.keys()):
            raise ImportFailure("Mapped Garmin activity missing or no longer owned; reconcile mappings")
        links = owner_links(items, links, config.get("reserved_site_ids", []))
    return collect(session, headers, owner, today, items, links, photos, stage, refresh)


def collect(session, headers, owner, today, items, links, photos, stage, refresh=None):
    if links.keys() - items.keys():
        raise ImportFailure("Approved Garmin activities missing from listing; reconcile mappings")
    rows, races = [], []
    transportation = 0
    for key, link in links.items():
        item = items[key]
        if item is None:
            continue
        event = (item.get("eventType") or {}).get("typeKey")
        race_event = event == "race"
        detail = None
        # SummarizedActivityDTO omits the optional description when there is no text.
        if race_event or item.get("activityName") is None or item.get("elapsedDuration") is None:
            detail = request(session, "GET", GARMIN + "/activity-service/activity/" + key, headers).json()
            if not isinstance(detail, dict):
                raise ImportFailure("Missing Garmin activity detail")
        row = compact(item, detail, link, photos or {})
        if event == "transportation":
            transportation += 1
        if refresh is not None:
            refresh.media[row["id"]] = (item, detail, headers)
            if not event:
                refresh.unclassified.add(row["id"])
        if race_event:
            race = {k: v for k, v in row.items() if k not in ("public", "non_training", "description", "tags", "strength_digest")}
            race.update(start=None, photos=row.get("photos", []))
            if stage is not None:
                try:
                    confirmed = race_route(session, headers, key, race, detail, link, stage,
                                           has_polyline=item.get("hasPolyline"))
                except (ImportFailure, requests.RequestException) as error:
                    if refresh is None:
                        raise
                    print(f"::warning::Keeping previous route ({type(error).__name__})", file=sys.stderr)
                    confirmed = False
                if refresh is not None and not confirmed:
                    refresh.uncertain_routes.add(row["id"])
            races.append(race)
        rows.append(row)
    check = listing(session, headers, owner, today)
    if items.keys() != check.keys():
        raise ListingChanged("Garmin activity IDs changed; discard snapshot")
    for key, link in links.items():
        if items[key] == check[key]:
            continue
        if (items[key] and check[key] and
                dict(items[key], hasImages=None) == dict(check[key], hasImages=None)):
            if refresh is not None:
                refresh.media.pop(str(link["site_id"]), None)
            continue
        if not items[key] or not check[key] or items[key]["ownerId"] != check[key]["ownerId"]:
            raise ImportFailure("Garmin activity ownership changed; discard snapshot")
        raise ListingChanged("Garmin activity fields changed; discard snapshot")
    rows.sort(key=lambda r: (r["date"], r["time"]), reverse=True)
    races.sort(key=lambda r: (r["date"], r["time"]), reverse=True)
    print(f"Garmin: {len(items) - len(links)} outside mapping, {len(links) - len(rows)} ineligible; "
          f"{sum('strength_digest' in r for r in rows)} marked strength descriptions; "
          f"{transportation} transportation events")
    return rows, races


def main():
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("mapping", type=Path)
    cli.add_argument("output", type=Path, help="New private snapshot directory outside the checkout")
    cli.add_argument("--photos", type=Path, help="Verified private Cloudflare JSONL manifest")
    cli.add_argument("--pages", type=Path, help="Original Pages directory to seed the append-only image inventory")
    cli.add_argument("--ssm", action="store_true", help="Read the Garmin key from AWS Parameter Store")
    args = cli.parse_args()
    root = Path(__file__).resolve().parents[1]
    if args.pages and not args.photos:
        cli.error("--pages requires --photos")
    if any(p.resolve().is_relative_to(root) for p in (args.mapping, args.output, args.photos, args.pages) if p):
        cli.error("Keep all import files outside the checkout")
    if args.output.exists():
        cli.error("Output must be a new directory")
    today = datetime.now(timezone.utc).date()
    try:
        config = json.loads(args.mapping.read_text(encoding="utf-8"))
        photos = {}
        if args.photos:
            with args.photos.open(encoding="utf-8") as lines:
                photos = galleries(lines)
        with TemporaryDirectory(dir=args.output.parent) as work:
            stage = Path(work)
            with requests.Session() as session:
                rows, races = fetch(session, config, today, use_ssm=args.ssm, photos=photos, stage=stage)
            write_training(stage, rows, races, today)
            if args.pages:
                if __package__:
                    from . import image_pages
                else:
                    import image_pages
                with args.photos.open(encoding="utf-8") as lines:
                    try:
                        inventory = image_pages.seed(args.pages, map(json.loads, lines))
                    except image_pages.MediaError as error:
                        raise ImportFailure(str(error)) from None
                (stage / "_data/garmin_media.json").write_text(json.dumps(inventory, sort_keys=True, indent=1) + "\n")
            subprocess.run(["node", root / "tools/build_run_highlights.js", stage], check=True,
                           stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            build(stage, stage / "training/strength", stage / "strength-cache.json")
            (stage / "strength-cache.json").unlink()
            stage.rename(args.output)
        if args.photos:
            total = sum(map(len, photos.values()))
            matched = sum(len(row.get("photos", [])) for row in rows)
            print(f"Cloudflare: {matched} of {total} verified photos linked; {total - matched} outside snapshot")
    except subprocess.CalledProcessError:
        print("Snapshot stopped: could not build run highlights", file=sys.stderr)
        return 1
    except ImportFailure as error:
        print(f"Snapshot stopped: {error}", file=sys.stderr)
        return 1
    except (ImportError, OSError, ValueError, KeyError, TypeError, AttributeError, OverflowError) as error:
        print(f"Snapshot stopped ({type(error).__name__}); no provider data logged", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
