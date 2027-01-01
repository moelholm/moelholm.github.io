"""Incremental Direct Upload to the existing, static-only image project."""
import base64
import hashlib
import json
import os
import re
import time

from blake3 import blake3


PROJECT = "moelholm-images"
ORIGIN = f"https://{PROJECT}.pages.dev"
INVENTORY_PATH = "/garmin-inventory.json"
API = "https://api.cloudflare.com/client/v4"
PHOTO = re.compile(r"/activities/([1-9][0-9]*)/[0-9a-f]{32}\.webp")
LIMIT = 25 * 1024 * 1024
# Verified initial deployment: 5,661 WebPs plus index.html. Never derive this from a refresh.
ARCHIVE_DIGEST = "75d7add1809ac766ee30e2e8801f0b90fa03acc04f520719c972446defa32734"
INITIAL_DEPLOYMENT = "9240333d-9869-49bd-8731-1a558da0789e"


class MediaError(RuntimeError):
    """Only include messages safe for public logs."""


class ImageUnavailable(MediaError):
    """The public Pages URL may not have propagated yet."""


class ImageDenied(MediaError):
    """A signed image reference may have expired."""


def asset_hash(path, data):
    # Same input as Wrangler's createFileHasher (workers-utils/src/asset-hash.ts).
    return blake3(base64.b64encode(data) + path.rsplit(".", 1)[1].encode()).hexdigest()[:32]


def manifest_digest(files):
    return hashlib.sha256(json.dumps(files, sort_keys=True, separators=(",", ":")).encode()).hexdigest()


def seed(pages, records):
    """Build the complete public file inventory once, including currently unlinked photos."""
    archive = {}
    deployments = set()
    for record in records:
        if record["status"] != "verified" or record["duplicate_of"] is not None:
            continue
        path = "/" + record["path"]
        if not PHOTO.fullmatch(path) or path in archive:
            raise MediaError("Invalid historical image path")
        data = (pages / path[1:]).read_bytes()
        if hashlib.sha256(data).hexdigest() != record["webp_sha256"]:
            raise MediaError("Historical WebP differs from verified archive")
        archive[path] = asset_hash(path, data)
        deployments.add(record["deployment_id"])
    archive["/index.html"] = asset_hash("/index.html", (pages / "index.html").read_bytes())
    actual = {"/" + p.relative_to(pages).as_posix() for p in pages.rglob("*") if p.is_file()}
    if deployments != {INITIAL_DEPLOYMENT} or archive.keys() != actual:
        raise MediaError("Incomplete or mixed image archive")
    state = dict(archive=archive, managed={}, pending=[])
    manifest(state)
    return state


def manifest(state):
    archive = state["archive"]
    files = dict(archive)
    if "/index.html" not in archive or manifest_digest(archive) != ARCHIVE_DIGEST:
        raise MediaError("Historical image inventory changed")
    for path, image in state["managed"].items():
        # A recovered WebP has no Garmin fingerprint until its original is seen again.
        if (path in archive or set(image) != {"hash", "source"}
                or (image["source"] is not None and not re.fullmatch("[a-f0-9]{64}", image["source"]))):
            raise MediaError("Invalid Garmin image inventory")
        files[path] = image["hash"]
    if len(files) >= 20000 or any((path != "/index.html" and not PHOTO.fullmatch(path))
                                or not re.fullmatch("[0-9a-f]{32}", key) for path, key in files.items()):
        raise MediaError("Invalid or oversized Pages inventory")
    return files


def recovery_paths():
    return os.getenv("GARMIN_RECOVERY_PATHS", "").split()


def deployment_paths(listing):
    """Extract only public photo paths, not directory names or response metadata."""
    paths = set()

    def visit(node, parent=""):
        if isinstance(node, list):
            for item in node:
                visit(item, parent)
        elif isinstance(node, dict):
            name = node.get("path") or node.get("name")
            for key, value in node.items():
                visit(key, parent)
                prefix = name if key in ("children", "files", "entries") else key
                folder = prefix.strip("/") if isinstance(prefix, str) else ""
                if re.fullmatch(r"activities(?:/[1-9][0-9]*)?", folder):
                    visit(value, folder + "/")
                elif parent == "activities/" and re.fullmatch(r"[1-9][0-9]*", folder):
                    visit(value, parent + folder + "/")
                else:
                    visit(value, parent)
        elif isinstance(node, str):
            for path in ("/" + node.lstrip("/"), "/" + parent + node.lstrip("/")):
                if PHOTO.fullmatch(path):
                    paths.add(path)

    visit(listing)
    return paths


def download(session, url, types):
    with session.get(url, stream=True, allow_redirects=False, timeout=30) as response:
        mime = response.headers.get("Content-Type", "").split(";")[0].strip().lower()
        if response.status_code == 403:
            # Never echo the XML response: it can include the signed request.
            if mime in ("application/xml", "text/xml"):
                body = next(iter(response.iter_content(4096)), b"")
                for reason in (b"ExpiredToken", b"SignatureDoesNotMatch", b"RequestTimeTooSkewed", b"AccessDenied"):
                    if b"<Code>" + reason + b"</Code>" in body:
                        if b"<Message>Request has expired</Message>" in body:
                            raise ImageDenied("Image request expired (HTTP 403)")
                        raise ImageDenied(f"Image access denied (HTTP 403, {reason.decode('ascii')})")
            raise ImageDenied("Image access denied (HTTP 403)")
        if response.status_code == 404 or (response.status_code == 200 and mime == "text/html"):
            raise ImageUnavailable(f"Image unavailable (HTTP {response.status_code})")
        if response.status_code != 200 or mime not in types:
            raise MediaError("Unexpected image response")
        data = bytearray()
        for chunk in response.iter_content(65536):
            data.extend(chunk)
            if len(data) > LIMIT:
                raise MediaError("Image too large")
        return mime, bytes(data)


class Pages:
    def __init__(self, session):
        self.session = session
        self.token = os.getenv("CLOUDFLARE_API_TOKEN")
        account = os.getenv("CLOUDFLARE_ACCOUNT_ID", "")
        if not self.token or not re.fullmatch("[0-9a-f]{32}", account):
            raise MediaError("Missing Cloudflare configuration")
        self.project = f"/accounts/{account}/pages/projects/{PROJECT}"

    def api(self, path, *, jwt=None, **kwargs):
        headers = {"Authorization": "Bearer " + (jwt or self.token)}
        response = self.session.request("POST" if kwargs else "GET", API + path, headers=headers,
                                        allow_redirects=False, timeout=60, **kwargs)
        if not 200 <= response.status_code < 300:
            raise MediaError(f"Cloudflare returned HTTP {response.status_code}")
        body = response.json()
        if not isinstance(body, dict) or body.get("success") is not True:
            raise MediaError("Cloudflare request rejected")
        if path in ("/pages/assets/upload", "/pages/assets/upsert-hashes"):
            if "result" not in body:
                print(f"Cloudflare acknowledged {path} without a result field")
            return
        if body.get("result") is None:
            raise MediaError("Missing Cloudflare response result")
        return body["result"]

    def verify(self, path, key, *, probe=False):
        # Keep negative cache entries from recovery probes off the gallery URL.
        url = ORIGIN + path + ("?inventory" if probe else "")
        _, raw = download(self.session, url, {"image/webp"})
        if asset_hash(path, raw) != key:
            raise MediaError("Published image differs from upload")

    def recover(self, message, old, files, deployment, target):
        # A failed verification can leave Pages ahead of Git, with more photos
        # arriving before the retry. Only accept an exact, verified intermediate manifest.
        if not isinstance(message, str) or not re.fullmatch(r"Garmin media [0-9a-f]{64}", message):
            raise MediaError("Local file inventory does not match production: missing or invalid deployment marker")
        live = old.copy()
        for path in sorted(files.keys() - old.keys()):
            activity = path.split("/")[2]
            try:
                self.verify(path, files[path], probe=True)
            except ImageUnavailable:
                print(f"Cloudflare: candidate for activity {activity} not available")
                continue
            print(f"Cloudflare: verified existing candidate for activity {activity}")
            live[path] = files[path]
        if message != "Garmin media " + manifest_digest(live):
            # Before checkpoints, a deployed file may no longer be available from Garmin.
            # Only trust paths after hashing the public bytes and matching the complete marker.
            paths = recovery_paths()
            if not paths:
                listing = self.api(f"{self.project}/deployments/{deployment}/files")
                paths = deployment_paths(listing)
                print(f"Cloudflare: {len(paths)} photo paths in deployment listing, "
                      f"{len(paths - live.keys())} absent from reconstructed inventory")
                if not paths:
                    raise MediaError("No photo paths in production deployment listing")
            for name in paths:
                path = "/" + name.lstrip("/")
                if path in live:
                    continue
                if not PHOTO.fullmatch(path):
                    raise MediaError("Unexpected path in recovery inventory")
                _, raw = download(self.session, ORIGIN + path, {"image/webp"})
                key = asset_hash(path, raw)
                if path in files and files[path] != key:
                    raise MediaError("Conflicting recovered photo")
                live[path] = key
            if message != "Garmin media " + manifest_digest(live):
                raise MediaError("Local file inventory does not match production after recovery")
            for path in live.keys() - files.keys():
                target["managed"][path] = {"hash": live[path], "source": None}
        print(f"Cloudflare: recovered {len(live) - len(old)} previously deployed images")

    def read_checkpoint(self, marker):
        for delay in (0, 2, 5, 10):
            if delay:
                time.sleep(delay)
            try:
                _, raw = download(self.session, ORIGIN + INVENTORY_PATH, {"application/json"})
            except ImageUnavailable:
                continue
            if marker == "Garmin inventory " + hashlib.sha256(raw).hexdigest():
                return json.loads(raw)
        raise MediaError("Production photo inventory does not match deployment")

    def checkpoint(self, target):
        files = manifest(target)
        raw = json.dumps(target["managed"], sort_keys=True, separators=(",", ":")).encode()
        key = asset_hash(INVENTORY_PATH, raw)
        files[INVENTORY_PATH] = key
        return files, "Garmin inventory " + hashlib.sha256(raw).hexdigest(), raw

    def publish(self, previous, target, assets):
        old, files = manifest(previous), manifest(target)
        if not old.items() <= files.items():
            raise MediaError("Cannot remove or replace published files")
        if files == old and not recovery_paths():
            return
        project = self.api(self.project)
        current = project["canonical_deployment"]
        # A direct upload can lack Git metadata. Only the pinned seed can omit the marker.
        metadata = (current.get("deployment_trigger") or {}).get("metadata") or {}
        message = metadata.get("commit_message")
        original = current["id"] == INITIAL_DEPLOYMENT and not previous["managed"]
        if isinstance(message, str) and message.startswith("Garmin inventory "):
            published = self.read_checkpoint(message)
            live = manifest(dict(archive=target["archive"], managed=published))
            if not old.items() <= live.items():
                raise MediaError("Production checkpoint is missing recorded files")
            for path, image in published.items():
                if target["managed"].setdefault(path, image)["hash"] != image["hash"]:
                    raise MediaError("Conflicting production checkpoint entry")
        elif not original and message != "Garmin media " + manifest_digest(old):
            self.recover(message, old, files, current["id"], target)
        if files == old:
            # Recovery alone need not create a deployment. Verify any checkpoint-only
            # additions before recording them in Git.
            recovered = manifest(target)
            for path in recovered.keys() - old.keys():
                self.verify(path, recovered[path])
            return
        files, marker, checkpoint = self.checkpoint(target)
        if message == marker:
            # A prior run may have published successfully before its site update landed.
            deployment = current["id"]
        else:
            jwt = self.api(self.project + "/upload-token").get("jwt")
            if not jwt:
                raise MediaError("Missing Pages upload permission")
            hashes = {"hashes": sorted(set(files.values()))}
            missing = self.api("/pages/assets/check-missing", jwt=jwt, json=hashes)
            if not isinstance(missing, list) or not set(missing).issubset(assets.keys() | {files[INVENTORY_PATH]}):
                raise MediaError("Pages is missing previously published assets")
            print(f"Cloudflare: {len(assets)} staged assets, {len(missing)} to upload")
            for key in missing:
                is_checkpoint = key == files[INVENTORY_PATH]
                encoded = base64.b64encode(checkpoint if is_checkpoint else assets[key].read_bytes()).decode("ascii")
                mime = "application/json" if is_checkpoint else "image/webp"
                self.api("/pages/assets/upload", jwt=jwt, json=[
                    dict(key=key, value=encoded, base64=True, metadata={"contentType": mime})
                ])
            self.api("/pages/assets/upsert-hashes", jwt=jwt, json=hashes)
            active = self.api(self.project)
            if (active["canonical_deployment"]["id"] != current["id"]
                    or active["production_branch"] != project["production_branch"]):
                raise MediaError("Image project changed during upload")
            result = self.api(self.project + "/deployments", files={
                "manifest": (None, json.dumps(files)), "branch": (None, project["production_branch"]),
                "commit_message": (None, marker),
            })
            deployment = result["id"]
            for _ in range(30):
                result = self.api(self.project + "/deployments/" + deployment)
                stage = result["latest_stage"]
                if stage["status"] in ("failure", "canceled") or result["environment"] != "production":
                    raise MediaError("Image deployment failed")
                if stage["name"] == "deploy" and stage["status"] == "success":
                    break
                time.sleep(2)
            else:
                raise MediaError("Image deployment did not finish")
        if self.api(self.project)["canonical_deployment"]["id"] != deployment:
            raise MediaError("Image deployment is not active")
        self.read_checkpoint(marker)
        del files[INVENTORY_PATH]
        for path in files.keys() - old.keys():
            for delay in (2, 5, 10):
                try:
                    self.verify(path, files[path])
                    break
                except ImageUnavailable:
                    time.sleep(delay)
            else:
                self.verify(path, files[path])
        print(f"Cloudflare: verified {len(files) - len(old)} new public images")
