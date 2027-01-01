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
PHOTO_BRANCH = "garmin-photos"
PHOTO_ORIGIN = f"https://{PHOTO_BRANCH}.{PROJECT}.pages.dev"
INVENTORY_PATH = "/garmin-inventory.json"
# The interrupted deployment contains files absent from Git. Never replace it.
INTERRUPTED = "facceccd5d5e24d5499fe3e2b314eb137cd20b949a7004576df57d3db90e92f5"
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
        if path in archive or not re.fullmatch("[a-f0-9]{64}", image["source"]):
            raise MediaError("Invalid Garmin image inventory")
        files[path] = image["hash"]
    if len(files) > 20000 or any((path != "/index.html" and not PHOTO.fullmatch(path))
                                or not re.fullmatch("[0-9a-f]{32}", key) for path, key in files.items()):
        raise MediaError("Invalid or oversized Pages inventory")
    return files


def photo_url(state, path):
    branch = state["managed"].get(path, {}).get("branch")
    if branch not in (None, PHOTO_BRANCH):
        raise MediaError("Invalid image branch")
    return (PHOTO_ORIGIN if branch else ORIGIN) + path


def download(session, url, types):
    with session.get(url, stream=True, allow_redirects=False, timeout=30) as response:
        mime = response.headers.get("Content-Type", "").split(";")[0].strip().lower()
        if response.status_code == 403:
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

    def verify(self, path, key, *, probe=False, origin=ORIGIN):
        # Keep negative cache entries from recovery probes off the gallery URL.
        url = origin + path + ("?inventory" if probe else "")
        _, raw = download(self.session, url, {"image/webp"})
        if asset_hash(path, raw) != key:
            raise MediaError("Published image differs from upload")

    def recover(self, message, old, files):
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
            raise MediaError(f"Local file inventory does not match production: verified {len(live) - len(old)} "
                             f"of {len(files) - len(old)} candidates; expected {message.removeprefix('Garmin media ')}, "
                             f"reconstructed {manifest_digest(live)}")
        print(f"Cloudflare: recovered {len(live) - len(old)} previously deployed images")

    def branch_head(self):
        page = 1
        while True:
            deployments = self.api(f"{self.project}/deployments?env=preview&page={page}&per_page=10")
            if not isinstance(deployments, list):
                raise MediaError("Invalid Pages deployment list")
            for deployment in deployments:
                metadata = deployment["deployment_trigger"]["metadata"]
                if metadata["branch"] != PHOTO_BRANCH:
                    continue
                stage = deployment["latest_stage"]
                if stage["status"] in ("failure", "canceled"):
                    continue
                if stage["name"] != "deploy" or stage["status"] != "success":
                    raise MediaError("Photo branch deployment still in progress")
                marker = metadata.get("commit_message")
                if not isinstance(marker, str) or not re.fullmatch(r"Garmin inventory [0-9a-f]{64}", marker):
                    raise MediaError("Unrecognized photo branch deployment")
                return marker
            if len(deployments) < 10:
                return None
            page += 1

    def read_checkpoint(self, marker):
        for delay in (0, 2, 5, 10):
            if delay:
                time.sleep(delay)
            try:
                _, raw = download(self.session, PHOTO_ORIGIN + INVENTORY_PATH, {"application/json"})
            except ImageUnavailable:
                continue
            if marker == "Garmin inventory " + hashlib.sha256(raw).hexdigest():
                return json.loads(raw)
        raise MediaError("Photo branch inventory does not match deployment")

    def branch_manifest(self, previous, target, assets, head):
        old = {p: img["hash"] for p, img in previous["managed"].items() if img.get("branch") == PHOTO_BRANCH}
        if head is not None:
            # The branch may be ahead of Git if a runner stopped after deployment.
            published = self.read_checkpoint(head)
            if not isinstance(published, dict):
                raise MediaError("Invalid photo branch inventory")
            for path, image in published.items():
                if (not PHOTO.fullmatch(path) or image.get("branch") != PHOTO_BRANCH
                        or set(image) != {"branch", "source", "hash"}
                        or not re.fullmatch("[0-9a-f]{32}", image["hash"])):
                    raise MediaError("Invalid photo branch entry")
                entry = target["managed"].setdefault(path, image)
                if entry["hash"] != image["hash"] or entry.get("branch") != PHOTO_BRANCH:
                    raise MediaError("Conflicting photo branch entry")
            if not old.items() <= {(p, img["hash"]) for p, img in published.items()}:
                raise MediaError("Photo branch is missing recorded files")
        elif old:
            raise MediaError("Missing photo branch deployment")
        manifest(target)
        images = {p: img for p, img in target["managed"].items() if img.get("branch") == PHOTO_BRANCH}
        files = {p: img["hash"] for p, img in images.items()}
        if not old.items() <= files.items() or len(files) >= 20000:
            raise MediaError("Incomplete or oversized photo branch")
        raw = json.dumps(images, sort_keys=True, separators=(",", ":")).encode()
        key = asset_hash(INVENTORY_PATH, raw)
        inventory = next(iter(assets.values())).parent / key
        inventory.write_bytes(raw)
        assets[key] = inventory
        files[INVENTORY_PATH] = key
        return old, files, "Garmin inventory " + hashlib.sha256(raw).hexdigest()

    def publish(self, previous, target, assets):
        old, files = manifest(previous), manifest(target)
        if not old.items() <= files.items():
            raise MediaError("Cannot remove or replace published files")
        if files == old:
            return
        project = self.api(self.project)
        current = project["canonical_deployment"]
        # A direct upload can lack Git metadata. Only the pinned seed can omit the marker.
        metadata = (current.get("deployment_trigger") or {}).get("metadata") or {}
        message = metadata.get("commit_message")
        isolated = message == "Garmin media " + INTERRUPTED
        if not isolated and any(image.get("branch") for image in previous["managed"].values()):
            raise MediaError("Original image deployment changed during isolated publication")
        if isolated:
            if project["production_branch"] == PHOTO_BRANCH:
                raise MediaError("Photo branch must not be production")
            # Keep all previously linked branch files, even after Garmin unlinks them.
            for path in files.keys() - old.keys():
                target["managed"][path]["branch"] = PHOTO_BRANCH
            message = self.branch_head()
            old, files, marker = self.branch_manifest(previous, target, assets, message)
            print(f"Cloudflare: {len(files) - 1} photos on {PHOTO_BRANCH}; production left untouched")
        else:
            marker = "Garmin media " + manifest_digest(files)
        if message == marker:
            # A prior run may have published successfully before its site update landed.
            deployment = current["id"]
        else:
            original = current["id"] == INITIAL_DEPLOYMENT and not previous["managed"]
            if not isolated and not original and message != "Garmin media " + manifest_digest(old):
                self.recover(message, old, files)
            jwt = self.api(self.project + "/upload-token").get("jwt")
            if not jwt:
                raise MediaError("Missing Pages upload permission")
            hashes = {"hashes": sorted(set(files.values()))}
            missing = self.api("/pages/assets/check-missing", jwt=jwt, json=hashes)
            if not isinstance(missing, list) or not set(missing).issubset(assets):
                raise MediaError("Pages is missing previously published assets")
            print(f"Cloudflare: {len(assets)} staged assets, {len(missing)} to upload")
            for key in missing:
                encoded = base64.b64encode(assets[key].read_bytes()).decode("ascii")
                mime = "application/json" if key == files.get(INVENTORY_PATH) else "image/webp"
                self.api("/pages/assets/upload", jwt=jwt, json=[
                    dict(key=key, value=encoded, base64=True, metadata={"contentType": mime})
                ])
            self.api("/pages/assets/upsert-hashes", jwt=jwt, json=hashes)
            if self.api(self.project)["canonical_deployment"]["id"] != current["id"]:
                raise MediaError("Image project changed during upload")
            if isolated and self.branch_head() != message:
                raise MediaError("Photo branch changed during upload")
            branch = PHOTO_BRANCH if isolated else project["production_branch"]
            environment = "preview" if isolated else "production"
            result = self.api(self.project + "/deployments", files={
                "manifest": (None, json.dumps(files)), "branch": (None, branch),
                "commit_message": (None, marker),
            })
            deployment = result["id"]
            for _ in range(30):
                result = self.api(self.project + "/deployments/" + deployment)
                stage = result["latest_stage"]
                if stage["status"] in ("failure", "canceled") or result["environment"] != environment:
                    raise MediaError("Image deployment failed")
                if stage["name"] == "deploy" and stage["status"] == "success":
                    break
                time.sleep(2)
            else:
                raise MediaError("Image deployment did not finish")
        if self.api(self.project)["canonical_deployment"]["id"] != (current["id"] if isolated else deployment):
            raise MediaError("Image deployment is not active")
        origin = PHOTO_ORIGIN if isolated else ORIGIN
        if isolated:
            self.read_checkpoint(marker)
            del files[INVENTORY_PATH]
        for path in files.keys() - old.keys():
            for delay in (2, 5, 10):
                try:
                    self.verify(path, files[path], origin=origin)
                    break
                except ImageUnavailable:
                    time.sleep(delay)
            else:
                self.verify(path, files[path], origin=origin)
        print(f"Cloudflare: verified {len(files) - len(old)} new public images")
