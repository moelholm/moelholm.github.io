"""Reconcile website galleries independently of the append-only Pages file inventory."""
import hashlib
import io
import json
import re
import sys
from datetime import datetime, timezone
from pathlib import Path
from urllib.parse import parse_qsl, unquote, urlsplit

import requests
from PIL import Image, ImageOps

if __package__:
    from . import fetch_garmin_activities as garmin
    from . import image_pages as pages
else:
    import fetch_garmin_activities as garmin
    import image_pages as pages


INVENTORY = "_data/garmin_media.json"
FORMATS = {"image/jpeg": "JPEG", "image/jpg": "JPEG", "image/png": "PNG", "image/webp": "WEBP"}
HISTORY_SLOTS = 72
RECENT_ACTIVITIES = 30
S3_ENDPOINT = re.compile(r"s3(?:[.-][a-z]{2}-[a-z]+-\d+)?\.amazonaws\.com")
BUCKET = "garmin-connect-prod"
# Reviewed "<activity-id> <photo-ref>" lines for photos Garmin permanently refuses to serve.
UNAVAILABLE = Path(__file__).with_name("garmin_unavailable_photos.txt")
MEDIA_ERRORS = (pages.MediaError, garmin.ImportFailure, OSError, ValueError, KeyError, TypeError,
                AttributeError, OverflowError, Image.DecompressionBombError, SyntaxError)


def warn(error, sid=None):
    reason = str(error) if isinstance(error, pages.MediaError) else type(error).__name__
    if isinstance(error, KeyError) and error.args and error.args[0] in (
            "canonical_deployment", "production_branch", "id", "latest_stage", "environment",
            "status", "name", "metadataDTO", "url", "activityId", "summaryDTO"):
        reason = f"missing provider field: {error.args[0]}"
    activity = f" for activity {sid}" if sid else ""
    print(f"::warning::Keeping previous gallery{activity}; media sync incomplete ({reason})", file=sys.stderr)


class InvalidReference(pages.MediaError):
    """Garmin may return a different reference on a fresh detail read."""


def source_key(url):
    if not isinstance(url, str) or not url:
        raise InvalidReference("Missing Garmin image URL")
    try:
        parsed = urlsplit(url)
    except ValueError:
        raise InvalidReference("Malformed Garmin image URL") from None
    host, path = parsed.hostname, parsed.path
    if parsed.scheme != "https":
        raise InvalidReference("Garmin image URL is not HTTPS" if parsed.scheme else "Missing Garmin image scheme")
    if not host:
        raise InvalidReference("Missing Garmin image host")
    if parsed.username is not None:
        raise InvalidReference("Garmin image URL contains user information")
    if parsed.netloc.lower() not in (host, host + ":443"):
        raise InvalidReference("Unexpected Garmin image port")
    if not path.strip("/"):
        raise InvalidReference("Missing Garmin image path")
    if parsed.fragment:
        raise InvalidReference("Garmin image URL contains a fragment")
    if "\\" in url:
        raise InvalidReference("Garmin image URL contains a backslash")
    # S3 can put the same bucket in the path or the host. Normalize only the
    # fingerprint: the request must keep the original signed URL.
    if S3_ENDPOINT.fullmatch(host) and path.startswith(f"/{BUCKET}/"):
        path = path.removeprefix(f"/{BUCKET}")
        if not path.strip("/") or any(part in (".", "..") for part in unquote(path).split("/")):
            raise InvalidReference("Invalid Garmin bucket path")
        host = f"{BUCKET}.s3.amazonaws.com"
    elif host.startswith(BUCKET + ".") and S3_ENDPOINT.fullmatch(host.removeprefix(BUCKET + ".")):
        host = f"{BUCKET}.s3.amazonaws.com"
    elif not host.endswith((".garmin.com", ".garmincdn.com")):
        safe_host = host if re.fullmatch(r"[a-z0-9.-]{1,253}", host) else "invalid hostname"
        raise InvalidReference(f"Unexpected Garmin image origin: {safe_host}")
    # Retain object selectors, not rotating signatures. Never persist even the unsigned URL.
    params = sorted((k, v) for k, v in parse_qsl(parsed.query, keep_blank_values=True)
                    if not k.lower().startswith("x-amz-")
                    and k.lower() not in ("expires", "signature", "policy", "key-pair-id"))
    return hashlib.sha256(json.dumps([host, path, params]).encode()).hexdigest()


def webp(mime, raw):
    with Image.open(io.BytesIO(raw), formats=[FORMATS[mime]]) as image:
        if image.width * image.height > 60_000_000 or getattr(image, "is_animated", False):
            raise pages.MediaError("Unsupported image size or animation")
        photo = ImageOps.exif_transpose(image).convert("RGB")
        photo.thumbnail((2048, 2048), Image.Resampling.LANCZOS)
        photo.info.clear()
        out = io.BytesIO()
        photo.save(out, "WEBP", quality=85, method=4)
    data = out.getvalue()
    with Image.open(io.BytesIO(data)) as check:
        check.load()
        if (len(data) > pages.LIMIT or check.format != "WEBP" or check.getexif()
                or {"exif", "xmp", "icc_profile"}.intersection(check.info)):
            raise pages.MediaError("Invalid converted image")
    return data


def image_list(session, headers, item, detail):
    if detail is None:
        key = garmin.identifier(item["activityId"])
        detail = garmin.request(session, "GET", garmin.GARMIN + "/activity-service/activity/" + key, headers).json()
        garmin.compact(item, detail, {"site_id": key}, {})
    images = detail["metadataDTO"].get("activityImages")
    # Garmin can return real photos even when the listing says hasImages=false.
    if not isinstance(images, list) or (not images and item.get("hasImages") is True):
        raise pages.MediaError("Incomplete Garmin image list")
    return [(image.get("url"), image.get("mediumUrl"), image.get("smallUrl")) for image in images]


def acknowledged():
    entries = set()
    for line in UNAVAILABLE.read_text().splitlines() if UNAVAILABLE.exists() else []:
        line = line.split("#", 1)[0].strip()
        if line:
            if not re.fullmatch(r"[1-9][0-9]* [0-9a-f]{12}", line):
                raise pages.MediaError("Invalid entry in garmin_unavailable_photos.txt")
            entries.add(tuple(line.split()))
    return entries


def photo_ref(url):
    # Stable across signature rotation and already public in the inventory.
    try:
        return source_key(url)[:12]
    except InvalidReference:
        return None


def recovered_gallery(prefix, count, visible, managed, client):
    # Restore only a complete activity-specific gallery. Never assign individual
    # Garmin fingerprints by position to files recovered without their originals.
    saved = [p for p in managed if p.startswith(prefix)]
    if len(saved) != count or any(managed[p]["source"] is not None for p in saved):
        return []
    if visible:
        return visible if set(visible) == set(saved) else []
    publisher = pages.Pages(client)
    for path in saved:
        publisher.verify(path, managed[path]["hash"])
    return saved


def reconcile(sid, urls, visible, state, client, work, *, retry=False):
    prefix = f"/activities/{sid}/"
    known = {image["source"]: path for path, image in state["managed"].items() if path.startswith(prefix)}
    additions, found, failures = {}, [], []
    for index, (original, medium, small) in enumerate(urls):
        variants = [("original", original)]
        if retry:
            variants.extend((size, url) for size, url in (("medium", medium), ("small", small))
                            if url and url != original)
        path = None
        for position, (size, url) in enumerate(variants):
            try:
                if position:
                    print(f"Garmin photos for activity {sid}: trying {size} image {index + 1}")
                source = source_key(url)
                path = known.get(source)
                if path is None:
                    if position and visible:
                        if position < len(variants) - 1:
                            continue
                        raise pages.MediaError("Cannot replace an existing gallery with smaller images")
                    mime, raw = pages.download(client, url, FORMATS)
                break
            except (InvalidReference, pages.ImageDenied, pages.ImageUnavailable) as error:
                if retry and index == 0 and position == 0 and isinstance(error, pages.ImageDenied):
                    saved = recovered_gallery(prefix, len(urls), visible, state["managed"], client)
                    if saved:
                        print(f"Garmin photos for activity {sid}: using {len(saved)} verified public photos")
                        return saved, [], {}, []
                if position < len(variants) - 1:
                    continue
                if not retry:
                    raise
                failures.append((index + 1, photo_ref(original), str(error)))
                path = False
            except pages.MediaError as error:
                # Keep the existing gallery rather than adding a smaller copy.
                if not retry or "smaller images" not in str(error):
                    raise
                failures.append((index + 1, photo_ref(original), str(error)))
                path = False
        if path is False:
            continue
        if path is None:
            path = prefix + hashlib.sha256(raw).hexdigest()[:32] + ".webp"
            if path in state["archive"]:
                continue
            if path not in state["managed"] and path not in additions:
                data = webp(mime, raw)
                key = pages.asset_hash(path, data)
                (work / key).write_bytes(data)
                additions[path] = {"hash": key, "source": source}
            elif path in state["managed"]:
                additions[path] = dict(state["managed"][path], source=source)
        if path not in found:
            found.append(path)
    if failures:
        # An incomplete observation is never evidence that a visible photo was removed.
        return found + [p for p in visible if p not in found], [], additions, failures
    # Only a second complete observation can hide a previously visible Garmin photo.
    # Keep its inventory entry forever, even when it no longer appears in the gallery.
    pending = set(state["pending"])
    missing = [p for p in visible if p in state["managed"] and p not in found and p not in pending]
    return found + missing, missing, additions, []


def refresh(site, stage, work, session, observations, rows, races, previous):
    state = json.loads((site / INVENTORY).read_text())
    files = pages.manifest(state)
    target = dict(archive=state["archive"], managed=state["managed"].copy(), pending=[])
    changes, assets = {}, {}
    # Check new and recent activities every run. Rotate through older ones without
    # fetching thousands of details per hour or writing a cursor to the public site.
    slot = int(datetime.now(timezone.utc).timestamp() // 3600) % HISTORY_SLOTS
    pending = set(state["pending"])
    accepted = acknowledged()
    with requests.Session() as client:
        client.trust_env = False
        for index, row in enumerate(rows):
            sid = row["id"]
            if sid not in observations:
                continue
            item, detail, headers = observations[sid]
            visible = [photo["url"].removeprefix(pages.ORIGIN) for photo in row.get("photos", [])]
            if not files.keys() >= set(visible):
                raise pages.MediaError("Published gallery not covered by inventory")
            # Historical galleries are complete as published; Garmin may have recompressed copies.
            if any(path in state["archive"] for path in visible):
                continue
            if (detail is None and not item.get("hasImages") and sid in previous and index >= RECENT_ACTIVITIES
                    and int(sid) % HISTORY_SLOTS != slot and pending.isdisjoint(visible)):
                continue
            try:
                urls = image_list(session, headers, item, detail)
                if index < RECENT_ACTIVITIES:
                    print(f"Garmin photos for activity {sid}: {len(urls)} listed, {len(visible)} previously linked")
                try:
                    paths, missing, additions, failures = reconcile(sid, urls, visible, state, client, work)
                except (InvalidReference, pages.ImageUnavailable, pages.ImageDenied) as error:
                    print(f"Garmin photos for activity {sid}: refreshing references ({error})")
                    # Never count a shorter retry as evidence that a photo was removed.
                    fresh = image_list(session, {**headers, "Cache-Control": "no-cache"}, item, None)
                    if len(fresh) != len(urls):
                        raise pages.MediaError(f"Image count changed on retry: {len(urls)} to {len(fresh)}")
                    paths, missing, additions, failures = reconcile(
                        sid, fresh, visible, state, client, work, retry=True)
                    print(f"Garmin photos for activity {sid}: refreshed references returned "
                          f"{len(fresh) - len(failures)} of {len(fresh)} photos")
            except MEDIA_ERRORS as error:
                warn(error, sid)
                continue
            for number, ref, reason in failures:
                if (sid, ref) in accepted:
                    print(f"Garmin photos for activity {sid}: photo {number} (ref {ref}) acknowledged as unavailable")
                else:
                    print(f"::warning::Photo {number} (ref {ref or 'unknown'}) skipped for activity {sid}; "
                          f"media sync incomplete ({reason})", file=sys.stderr)
            changes[sid] = [{"url": pages.ORIGIN + p, "thumb": pages.ORIGIN + p} for p in paths]
            target["pending"].extend(missing)
            target["managed"].update(additions)
            if additions:
                print(f"Garmin photos for activity {sid}: {len(additions.keys() - files.keys())} new files staged")
            for path, image in additions.items():
                if path not in files:
                    assets[image["hash"]] = work / image["hash"]
        if assets:
            pages.Pages(client).publish(state, target, assets)
    target["pending"].sort()
    output = stage / INVENTORY
    output.parent.mkdir(parents=True, exist_ok=True)
    output.write_text(json.dumps(target, sort_keys=True, indent=1) + "\n")
    for row in rows:
        if row["id"] in changes:
            if changes[row["id"]]:
                row["photos"] = changes[row["id"]]
            else:
                row.pop("photos", None)
    for race in races:
        if race["id"] in changes:
            race["photos"] = changes[race["id"]]
    print(f"Garmin photo scan complete: {len(changes)} galleries processed, "
          f"{len(target['managed']) - len(state['managed'])} new verified files")
