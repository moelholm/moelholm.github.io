import base64
import hashlib
import io
import json
import os
import unittest
from contextlib import redirect_stderr, redirect_stdout
from copy import deepcopy
from datetime import date
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import MagicMock, Mock, patch

from PIL import Image

from tools import fetch_garmin_activities as garmin, garmin_media, image_pages as pages, sync_garmin


OLD = "/activities/456/" + "a" * 32 + ".webp"
ARCHIVE = {"/index.html": "1" * 32, OLD: "2" * 32}
URL = "https://images.garmin.com/photos/one.jpg?X-Amz-Signature=temporary"
TODAY = date(2026, 12, 19)


def link(path):
    return {"url": pages.ORIGIN + path, "thumb": pages.ORIGIN + path}


def jpeg():
    out = io.BytesIO()
    exif = Image.Exif()
    exif[270] = "private metadata"
    exif[274] = 6
    Image.new("RGB", (2400, 1200), "blue").save(out, "JPEG", exif=exif, icc_profile=b"private")
    return out.getvalue()


def image_response(raw, mime="image/jpeg", status=200):
    response = MagicMock(status_code=status, headers={"Content-Type": mime})
    response.__enter__.return_value = response
    response.iter_content.return_value = [raw]
    return response


class GarminMediaTests(unittest.TestCase):
    def setUp(self):
        tmp = TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.site = self.root / "site"
        self.inventory = self.site / garmin_media.INVENTORY
        self.state = dict(archive=ARCHIVE, managed={}, pending=[])
        self.row = dict(id="456", source="garmin", public=True, date=TODAY.isoformat(),
                        url="https://connect.garmin.com/modern/activity/123")
        garmin.write_training(self.site, [self.row], [dict(self.row, start=None, photos=[])], TODAY)
        self.inventory.write_text(json.dumps(self.state))
        for context in (patch.object(pages, "ARCHIVE_DIGEST", pages.manifest_digest(ARCHIVE)),
                        patch.dict(os.environ, CLOUDFLARE_ACCOUNT_ID="a" * 32,
                                   CLOUDFLARE_API_TOKEN="cloudflare-key"),
                        patch.object(garmin, "authenticate", return_value={"Authorization": "garmin-key"})):
            context.start()
            self.addCleanup(context.stop)

    def sync(self, urls, *, name="Race", flag=None, client=None, race=True, refreshed=None):
        item = dict(activityId=123, ownerId=45, activityType={"typeKey": "running"},
                    eventType={"typeKey": "race" if race else "uncategorized"},
                    startTimeLocal="2026-12-19 10:00:00", hasImages=bool(urls) if flag is None else flag)
        if not race:
            garmin.write_training(self.site, [self.row], [], TODAY)
            item.update(activityName=name, elapsedDuration=110)
        detail = dict(activityId=123, userProfileId=45, activityName=name, activityTypeDTO=item["activityType"],
                      eventTypeDTO=item["eventType"], summaryDTO=dict(startTimeLocal=item["startTimeLocal"],
                      elapsedDuration=110), metadataDTO={"activityImages": [{"url": u} for u in urls]})
        api = MagicMock()
        results = ([item], [], detail, [item], []) if race else ([item], [], [item], [], detail)
        if refreshed is not None:
            images = [u if isinstance(u, dict) else {"url": u} for u in refreshed]
            results += (dict(detail, metadataDTO={"activityImages": images}),)
        api.request.side_effect = [Mock(status_code=200, **{"json.return_value": result}) for result in results]
        api.__enter__.return_value = api
        client = client or MagicMock()
        client.__enter__.return_value = client
        with patch.object(garmin.requests, "Session", side_effect=[api, client]):
            sync_garmin.sync(self.root, TODAY)
        [row] = json.loads((self.site / "_data/training.json").read_text())
        if race:
            [result] = json.loads((self.site / "_data/races.json").read_text())
            self.assertEqual(result["photos"], row.get("photos", []))
        return row, json.loads(self.inventory.read_text())

    def test_historical_gallery_stays_unchanged_while_activity_updates(self):
        self.row["photos"] = [link(OLD)]
        garmin.write_training(self.site, [self.row], [dict(self.row, start=None)], TODAY)
        with patch.object(garmin_media, "image_list") as images, patch.object(pages.Pages, "publish") as publish:
            for race in (True, False):
                row, state = self.sync([URL], name="Updated", race=race)
                self.assertEqual(row["name"], "Updated")
                self.assertEqual(row["photos"], [link(OLD)])
                self.assertEqual(state, self.state)
            images.assert_not_called()
            publish.assert_not_called()

    def test_real_garmin_image_format_even_when_listing_says_no_photos(self):
        url = "https://garmin-connect-prod.s3.amazonaws.com/photo.jpg?X-Amz-Signature=temporary"
        client = MagicMock()
        client.get.return_value = image_response(jpeg(), mime="image/jpg")
        with patch.object(pages.Pages, "publish") as publish:
            row, state = self.sync([url], flag=False, client=client, race=False)
            publish.assert_called_once()
            [path] = state["managed"]
            self.assertEqual(row["photos"], [link(path)])
            self.assertNotIn("temporary", json.dumps([row, state]))
            self.assertEqual(garmin_media.source_key(url), garmin_media.source_key(url.replace("temporary", "new")))
            for regional in ("s3.us-east-1", "s3-us-west-2"):
                self.assertEqual(garmin_media.source_key(url), garmin_media.source_key(url.replace("s3", regional)))
            for host in ("other.s3.amazonaws.com", "garmin-connect-prod.s3.amazonaws.com.example.org",
                         "other.s3.us-east-1.amazonaws.com", "garmin-connect-prod.s3.us-east-1.amazonaws.com.evil.org"):
                with self.assertRaises(pages.MediaError):
                    garmin_media.source_key("https://" + host + "/photo.jpg")

    def test_path_style_garmin_bucket_preserves_signature_and_object_identity(self):
        path = "/activity_images/photo.jpg?X-Amz-Signature=temporary"
        original = "https://garmin-connect-prod.s3.amazonaws.com" + path
        for host in ("s3.amazonaws.com", "s3.us-east-1.amazonaws.com", "s3-us-west-2.amazonaws.com"):
            url = f"https://{host}/garmin-connect-prod{path}"
            self.assertEqual(garmin_media.source_key(url), garmin_media.source_key(original))
        for invalid in ("other", "garmin-connect-prod-other", "garmin-connect-prod/..",
                        "garmin-connect-prod/%2e%2e", "garmin-connect-prod/%2E%2E%2Fother"):
            with self.assertRaises(pages.MediaError):
                garmin_media.source_key(f"https://s3.amazonaws.com/{invalid}{path}")

    def test_rejections_identify_the_rule_without_exposing_url_contents(self):
        for url, reason in [
            ("http://images.garmin.com/private", "not HTTPS"),
            ("https://private@images.garmin.com/photo", "user information"),
            ("https://images.garmin.com:8080/private", "port"),
            ("https://images.garmin.com/?signature=private", "path"),
            ("https://images.garmin.com/photo#private", "fragment"),
            ("https://images.garmin.com/photo\\private", "backslash"),
            ("https://other.example.org/private?signature=private", "other.example.org"),
        ]:
            with self.subTest(reason=reason), self.assertRaisesRegex(garmin_media.InvalidReference, reason) as caught:
                garmin_media.source_key(url)
            self.assertNotIn("private", str(caught.exception))

    def test_stale_reference_is_relisted_before_recovering_the_batch(self):
        client = MagicMock()
        client.get.return_value = image_response(jpeg())
        url = "https://s3.amazonaws.com/garmin-connect-prod/activity_images/photo.jpg?X-Amz-Signature=fresh"
        with patch.object(pages.Pages, "publish") as publish, redirect_stdout(io.StringIO()) as log:
            row, state = self.sync(["https://[images.garmin.com/photo.jpg"], refreshed=[url], client=client)
        self.assertIn("activity 456: refreshing references (Malformed Garmin image URL)", log.getvalue())
        self.assertIn("activity 456: refreshed references succeeded", log.getvalue())
        self.assertIn("activity 456: 1 new files staged", log.getvalue())
        self.assertNotIn("X-Amz-Signature", log.getvalue())
        client.get.assert_called_once_with(url, stream=True, allow_redirects=False, timeout=30)
        publish.assert_called_once()
        self.assertEqual(row["photos"], [link(next(iter(state["managed"])))])
        self.assertNotIn("fresh", json.dumps(state))

    def test_expired_download_uses_fresh_signature_and_rechecks_every_photo(self):
        client = MagicMock()
        client.get.side_effect = [image_response(b"", status=403), image_response(jpeg())]
        fresh = URL.replace("temporary", "renewed")
        with patch.object(pages.Pages, "publish"):
            row, _ = self.sync([URL], refreshed=[fresh], client=client)
        self.assertEqual([call.args[0] for call in client.get.call_args_list], [URL, fresh])
        self.assertEqual(len(row["photos"]), 1)

    def test_forbidden_download_reports_only_known_reasons(self):
        client = MagicMock()
        for code, message, expected in [
            ("AccessDenied", "Request has expired", "expired"),
            ("SignatureDoesNotMatch", "temporary", "SignatureDoesNotMatch"),
            ("temporary", "temporary", "HTTP 403"),
        ]:
            body = f"<Error><Code>{code}</Code><Message>{message}</Message><Key>temporary</Key></Error>"
            client.get.return_value = image_response(body.encode(), "application/xml", status=403)
            with self.assertRaisesRegex(pages.ImageDenied, expected) as caught:
                pages.download(client, URL, garmin_media.FORMATS)
            self.assertNotIn("temporary", str(caught.exception))

    def test_denied_original_uses_verified_medium_then_reuses_it(self):
        client = MagicMock()
        medium = URL.replace("one", "medium")
        refreshed = [{"url": URL, "mediumUrl": medium}]
        denied = image_response(b"", status=403)
        client.get.side_effect = [denied, denied, image_response(jpeg()), denied, denied]
        with patch.object(pages.Pages, "publish") as publish, redirect_stderr(io.StringIO()) as warnings:
            row, _ = self.sync([URL], refreshed=refreshed, client=client)
            again, _ = self.sync([URL], refreshed=refreshed, client=client)
        self.assertEqual(warnings.getvalue(), "")
        self.assertEqual(len(row["photos"]), 1)
        self.assertEqual(again["photos"], row["photos"])
        self.assertEqual([c.args[0] for c in client.get.call_args_list], [URL, URL, medium, URL, URL])
        publish.assert_called_once()

    def test_missing_original_cannot_replace_a_gallery_with_medium_images(self):
        client = MagicMock()
        client.get.return_value = image_response(jpeg())
        with patch.object(pages.Pages, "publish"), redirect_stderr(io.StringIO()) as warnings:
            row, _ = self.sync([URL], client=client)
            again, _ = self.sync([None], refreshed=[{"mediumUrl": URL.replace("one", "medium")}], client=client)
        self.assertIn("Cannot replace", warnings.getvalue())
        self.assertEqual(again["photos"], row["photos"])
        self.assertEqual(client.get.call_count, 1)

    def test_new_backdated_activities_are_checked_immediately_and_history_rotates(self):
        rows = [{"id": str(i)} for i in range(1, 35)]
        observations = {r["id"]: ({"activityId": r["id"], "hasImages": False}, None, {}) for r in rows}
        previous = set(observations) - {"34"}
        with patch.object(garmin_media, "datetime") as clock, \
                patch.object(garmin_media, "image_list", return_value=[]) as images:
            for hour in (31, 32):
                images.reset_mock()
                clock.now.return_value.timestamp.return_value = hour * 3600
                garmin_media.refresh(self.site, self.root / "stage", self.root, None,
                                     observations, rows, [], previous)
                checked = [call.args[2]["activityId"] for call in images.call_args_list]
                self.assertEqual(checked, [str(i) for i in range(1, 31)] + [str(hour), "34"])

    def test_missing_photo_list_cannot_confirm_removal(self):
        with self.assertRaises(pages.MediaError):
            garmin_media.image_list(None, {}, {"hasImages": False}, {"metadataDTO": {}})

    def test_incremental_upload_then_unlink_and_restore_without_changing_pages(self):
        raw = jpeg()
        client = MagicMock()
        client.get.return_value = image_response(raw)
        with patch.object(pages.Pages, "publish") as publish:
            def inspect(previous, target, assets):
                self.assertEqual(previous, self.state)
                self.assertEqual(len(assets), 1)
                key, file = next(iter(assets.items()))
                self.assertEqual(pages.asset_hash("photo.webp", file.read_bytes()), key)
                with Image.open(file) as image:
                    self.assertEqual((image.format, image.size), ("WEBP", (1024, 2048)))
                    self.assertFalse(image.getexif())
                    self.assertFalse({"xmp", "icc_profile", "exif"}.intersection(image.info))
            publish.side_effect = inspect
            row, state = self.sync([URL], client=client)
            client.get.assert_called_once_with(URL, stream=True, allow_redirects=False, timeout=30)
            [path] = state["managed"]
            self.assertEqual(row["photos"], [link(path)])
            self.assertNotIn("temporary", json.dumps([row, state]))
            self.assertNotIn("images.garmin.com", json.dumps([row, state]))
            rotated = URL.replace("temporary", "renewed")
            same, _ = self.sync([rotated], client=client)
            self.assertEqual(same["photos"], row["photos"])
            first, pending = self.sync([], client=client)
            self.assertEqual(first["photos"], row["photos"])
            self.assertEqual(pending["pending"], [path])
            second, hidden = self.sync([], client=client)
            self.assertNotIn("photos", second)
            self.assertEqual(pages.manifest(hidden), pages.manifest(state))
            restored, _ = self.sync([rotated], client=client)
            self.assertEqual(restored["photos"], row["photos"])
            self.assertEqual(client.get.call_count, 1)
            publish.assert_called_once()

    def test_incomplete_or_expired_images_cannot_remove_links_or_block_activity_updates(self):
        client = MagicMock()
        client.get.side_effect = [image_response(jpeg()), image_response(b"denied", status=403)]
        with patch.object(pages.Pages, "publish") as publish, redirect_stderr(io.StringIO()) as warnings:
            row, _ = self.sync([URL], client=client)
            self.sync([])
            for urls, flag in [([], True), ([URL.replace("one", "two")], True),
                               (["https://images.garmin.com.example.org/private?signature=temporary"], True)]:
                updated, state = self.sync(urls, flag=flag, name="Updated", client=client, refreshed=urls)
                self.assertEqual(updated["name"], "Updated")
                self.assertEqual(updated["photos"], row["photos"])
                self.assertEqual(state["pending"], [])
            self.assertEqual(client.get.call_count, 2)
            publish.assert_called_once()
            self.assertIn("::warning::", warnings.getvalue())
            self.assertIn("images.garmin.com.example.org", warnings.getvalue())
            self.assertNotIn("/private", warnings.getvalue())
            self.assertNotIn("temporary", warnings.getvalue())

    def test_failed_publication_never_exposes_unverified_links(self):
        client = MagicMock()
        client.get.return_value = image_response(jpeg())
        with patch.object(pages.Pages, "publish", side_effect=pages.MediaError("Upload failed")), \
                redirect_stderr(io.StringIO()) as warnings:
            row, state = self.sync([URL], name="Corrected", client=client)
        self.assertEqual(row["name"], "Corrected")
        self.assertNotIn("photos", row)
        self.assertEqual(state, self.state)
        self.assertIn("Upload failed", warnings.getvalue())

    def test_pages_accepts_empty_acknowledgements_only_for_asset_writes(self):
        client = Mock()
        response = client.request.return_value
        response.status_code = 200
        response.json.return_value = {"success": True, "errors": [], "messages": []}
        publisher = pages.Pages(client)
        for endpoint in ("upload", "upsert-hashes"):
            publisher.api("/pages/assets/" + endpoint, jwt="upload", json=[])
        with self.assertRaisesRegex(pages.MediaError, "result"):
            publisher.api("/pages/assets/check-missing", jwt="upload", json={})
        response.json.return_value = {"success": False}
        with self.assertRaises(pages.MediaError):
            publisher.api("/pages/assets/upload", jwt="upload", json=[])

    def test_pages_sends_complete_manifest_but_uploads_only_missing_bytes_and_retries_safely(self):
        raw = garmin_media.webp("image/jpeg", jpeg())
        path = "/activities/456/" + "b" * 32 + ".webp"
        key = pages.asset_hash(path, raw)
        file = self.root / key
        file.write_bytes(raw)
        target = dict(self.state, managed={path: dict(hash=key, source="a" * 64)})
        current = dict(id=pages.INITIAL_DEPLOYMENT)
        project = dict(canonical_deployment=current, production_branch="main")
        checkpoint = json.dumps(target["managed"], sort_keys=True, separators=(",", ":")).encode()
        marker = "Garmin inventory " + hashlib.sha256(checkpoint).hexdigest()
        deployed = dict(canonical_deployment=dict(id="new", deployment_trigger={"metadata": {"commit_message": marker}}))
        client = MagicMock()
        receipt = image_response(checkpoint, "application/json")
        client.get.side_effect = [receipt, image_response(b"", status=404), image_response(raw, "image/webp"),
                                  receipt, receipt, image_response(raw, "image/webp")]
        publisher = pages.Pages(client)
        publisher.api = Mock(side_effect=[project, {"jwt": "upload"}, [key], None, None, project, {"id": "new"},
                                        dict(environment="production", latest_stage=dict(name="deploy", status="success")),
                                        deployed, deployed, deployed])
        with patch.object(pages.time, "sleep") as sleep:
            publisher.publish(self.state, target, {key: file})
            sleep.assert_called_once_with(2)
        publisher.publish(self.state, target, {key: file})
        calls = publisher.api.call_args_list
        [upload] = [c for c in calls if c.args[0].endswith("/upload")]
        self.assertEqual(base64.b64decode(upload.kwargs["json"][0]["value"]), raw)
        [deploy] = [c for c in calls if c.args[0].endswith("/deployments")]
        self.assertEqual(json.loads(deploy.kwargs["files"]["manifest"][1]), {
            **ARCHIVE, path: key, pages.INVENTORY_PATH: pages.asset_hash(pages.INVENTORY_PATH, checkpoint)})
        self.assertEqual(client.get.call_count, 6)

    def test_sync_recovers_verified_partial_batch_before_publishing_more_photos(self):
        first = jpeg()
        second = io.BytesIO()
        Image.new("RGB", (100, 100), "red").save(second, "JPEG")
        client = MagicMock()
        public = {}
        for data in (first, second.getvalue()):
            path = "/activities/456/" + hashlib.sha256(data).hexdigest()[:32] + ".webp"
            public[path] = garmin_media.webp("image/jpeg", data)
        prior, new = public
        # Pages went live but verification failed before the site inventory was saved.
        marker = "Garmin media " + pages.manifest_digest({**ARCHIVE, prior: pages.asset_hash(prior, public[prior])})
        project = dict(production_branch="main", canonical_deployment=dict(
            id="prior", deployment_trigger={"metadata": {"commit_message": marker}}))
        deployed = dict(canonical_deployment=dict(id="new"))
        publisher = Mock(side_effect=[project, {"jwt": "upload"}, [], None, project, {"id": "new"},
                                      dict(environment="production", latest_stage=dict(name="deploy", status="success")),
                                      deployed])

        def get(url, **kwargs):
            if url == pages.ORIGIN + pages.INVENTORY_PATH:
                images = {p: dict(hash=pages.asset_hash(p, public[p]), source=garmin_media.source_key(u))
                          for p, u in zip(public, (URL, URL.replace("one", "two")))}
                return image_response(json.dumps(images, sort_keys=True, separators=(",", ":")).encode(),
                                      "application/json")
            if url.startswith(pages.ORIGIN):
                if url == pages.ORIGIN + new + "?inventory":
                    return image_response(b"", status=404)
                return image_response(public[url.removeprefix(pages.ORIGIN).removesuffix("?inventory")], "image/webp")
            return image_response(first if url == URL else second.getvalue())

        client.get.side_effect = get
        with patch.object(pages.Pages, "api", publisher):
            row, state = self.sync([URL, URL.replace("one", "two")], client=client)
        self.assertEqual(row.get("photos"), [link(prior), link(new)])
        self.assertEqual(len(state["managed"]), 2)

    def test_lost_git_update_recovers_production_files_without_originals(self):
        project = dict(production_branch="main", canonical_deployment=dict(id=pages.INITIAL_DEPLOYMENT))
        client = MagicMock()
        responses = {}
        images, inventory = {}, {}
        stage = dict(name="deploy", status="success")
        for index, color in enumerate(("blue", "red")):
            buf = io.BytesIO()
            Image.new("RGB", (32, 32), color).save(buf, "JPEG")
            raw = buf.getvalue()
            path = "/activities/456/" + hashlib.sha256(raw).hexdigest()[:32] + ".webp"
            data = garmin_media.webp("image/jpeg", raw)
            key = pages.asset_hash(path, data)
            responses[path] = key
            images[pages.ORIGIN + path] = data
            url = URL.replace("one", color)
            previous = json.dumps(inventory, sort_keys=True, separators=(",", ":")).encode()
            inventory[path] = dict(hash=key, source=garmin_media.source_key(url))
            checkpoint = json.dumps(inventory, sort_keys=True, separators=(",", ":")).encode()
            checkpoint_key = pages.asset_hash(pages.INVENTORY_PATH, checkpoint)
            downloads = [image_response(raw)]
            if index:
                downloads.append(image_response(previous, "application/json"))
            downloads.append(image_response(checkpoint, "application/json"))

            def get(address, **kwargs):
                if address in images:
                    return image_response(images[address], "image/webp")
                return downloads.pop(0)

            client.get.side_effect = get
            deployed = dict(production_branch="main", canonical_deployment=dict(id=f"batch-{index}"))
            with patch.object(pages.Pages, "api", side_effect=[
                    project, {"jwt": "upload"}, [key, checkpoint_key], None, None, None, project,
                    {"id": f"batch-{index}"}, dict(environment="production", latest_stage=stage), deployed]) as api:
                row, state = self.sync([url], client=client)
            [deploy] = [c for c in api.call_args_list if c.args[0].endswith("/deployments")]
            payload = deploy.kwargs["files"]
            self.assertEqual(payload["branch"][1], "main")
            self.assertEqual(json.loads(payload["manifest"][1]), {
                **ARCHIVE, **responses, pages.INVENTORY_PATH: checkpoint_key})
            project = deployed
            project["canonical_deployment"]["deployment_trigger"] = {
                "metadata": {"commit_message": payload["commit_message"][1]}}
            self.assertEqual(row["photos"][0]["url"], pages.ORIGIN + path)
            self.assertIn(row["photos"][0]["url"], [c.args[0] for c in client.get.call_args_list])
            self.assertEqual(state["archive"], ARCHIVE)
            self.assertEqual(state["managed"], inventory)
            if not index:
                # Simulate a runner disappearing before committing either generated file.
                self.inventory.write_text(json.dumps(self.state))
                garmin.write_training(self.site, [self.row], [dict(self.row, start=None, photos=[])], TODAY)

        sync_garmin.read_seed(self.site)
        project["canonical_deployment"]["deployment_trigger"]["metadata"]["commit_message"] = "unrelated"
        target = deepcopy(state)
        target["managed"]["/activities/456/" + "c" * 32 + ".webp"] = dict(hash="3" * 32, source="b" * 64)
        with patch.object(pages.Pages, "api", return_value=project) as api:
            with self.assertRaisesRegex(pages.MediaError, "invalid deployment marker"):
                pages.Pages(client).publish(state, target, {})
            api.assert_called_once()

    def test_invalid_production_checkpoint_cannot_trigger_upload(self):
        client = MagicMock()
        client.get.return_value = image_response(b"{}", "application/json")
        publisher = pages.Pages(client)
        with patch.object(pages.time, "sleep"), self.assertRaisesRegex(pages.MediaError, "does not match deployment"):
            publisher.read_checkpoint("Garmin inventory " + "a" * 64)

    def test_pre_checkpoint_files_recovered_only_with_matching_production_bytes(self):
        path = "/activities/456/" + "c" * 32 + ".webp"
        data = garmin_media.webp("image/jpeg", jpeg())
        key = pages.asset_hash(path, data)
        marker = "Garmin media " + pages.manifest_digest({**ARCHIVE, path: key})
        client = MagicMock()
        publisher = pages.Pages(client)
        publisher.api = Mock(return_value={"files": [{"path": path[1:]}], "total": 1})
        target = deepcopy(self.state)
        client.get.side_effect = [image_response(b"wrong", "image/webp"), image_response(data, "image/webp")]
        with patch.dict(os.environ, GARMIN_RECOVERY_PATHS=""):
            with self.assertRaisesRegex(pages.MediaError, "does not match production"):
                publisher.recover(marker, ARCHIVE, ARCHIVE, "active", target)
            self.assertEqual(target, self.state)
            publisher.recover(marker, ARCHIVE, ARCHIVE, "active", target)
        self.assertEqual(target["managed"][path], {"source": None, "hash": key})
        self.assertEqual(client.get.call_args.args[0], pages.ORIGIN + path)
        self.assertEqual(pages.manifest(target), {**ARCHIVE, path: key})

    def test_deployment_file_shapes_only_yield_valid_activity_paths(self):
        name = OLD.rsplit("/", 1)[-1]
        for listing in (
            [{"path": OLD}, {"path": "/index.html"}],
            {"files": {OLD: ARCHIVE[OLD]}, "metadata": {"total": 1}},
            {"activities": {"456": {name: ARCHIVE[OLD]}}},
            {"name": "activities", "children": [{"name": "456", "files": [{"name": name}]}]},
        ):
            with self.subTest(listing=listing):
                self.assertEqual(pages.deployment_paths(listing), {OLD})
        self.assertEqual(pages.deployment_paths(["https://example.org" + OLD, OLD + "?key=private",
                                                 "/activities/456/../" + name, "/index.html"]), set())

    def test_manual_recovery_without_new_photos_does_not_redeploy(self):
        path = "/activities/456/" + "c" * 32 + ".webp"
        data = garmin_media.webp("image/jpeg", jpeg())
        key = pages.asset_hash(path, data)
        marker = "Garmin media " + pages.manifest_digest({**ARCHIVE, path: key})
        current = dict(id="active", deployment_trigger={"metadata": {"commit_message": marker}})
        client = MagicMock()
        client.get.return_value = image_response(data, "image/webp")
        with patch.dict(os.environ, GARMIN_RECOVERY_PATHS=path), patch.object(
                pages.Pages, "api", return_value=dict(canonical_deployment=current)) as api:
            row, state = self.sync([], client=client)
        api.assert_called_once()
        self.assertNotIn("photos", row)
        self.assertEqual(state["managed"][path], dict(hash=key, source=None))

    def test_manual_recovery_paths_cannot_redirect_downloads_or_override_digest(self):
        client = MagicMock()
        publisher = pages.Pages(client)
        marker = "Garmin media " + "a" * 64
        for value in ("https://example.org/other", "/activities/456/../../file.webp"):
            with patch.dict(os.environ, GARMIN_RECOVERY_PATHS=value), self.assertRaisesRegex(
                    pages.MediaError, "Unexpected path"):
                publisher.recover(marker, ARCHIVE, ARCHIVE, "active", deepcopy(self.state))
        client.get.assert_not_called()

    def test_no_deployment_on_missing_archive_file_stale_inventory_or_removal(self):
        publisher = pages.Pages(MagicMock())
        path = "/activities/456/" + "b" * 32 + ".webp"
        target = dict(self.state, managed={path: dict(hash="3" * 32, source="a" * 64)})
        publisher.api = Mock()
        broken = deepcopy(target)
        del broken["archive"][OLD]
        for old, new in ((self.state, broken), (target, self.state)):
            with self.assertRaises(pages.MediaError):
                publisher.publish(old, new, {})
        publisher.api.assert_not_called()
        current = dict(id="unknown")
        publisher.api.return_value = dict(canonical_deployment=current)
        with self.assertRaisesRegex(pages.MediaError, "production"):
            publisher.publish(self.state, target, {})
        current["deployment_trigger"] = {"metadata": {"commit_message": "Garmin media " + "a" * 64}}
        publisher.api.side_effect = [dict(canonical_deployment=current), [], dict(canonical_deployment=current)]
        publisher.session.get.return_value = image_response(b"", status=404)
        with self.assertRaisesRegex(pages.MediaError, "production"):
            publisher.publish(self.state, target, {})
        publisher.session.get.return_value = image_response(b"wrong", "image/webp")
        with self.assertRaisesRegex(pages.MediaError, "differs"):
            publisher.publish(self.state, target, {})
        current["id"] = pages.INITIAL_DEPLOYMENT
        publisher.api.side_effect = [dict(canonical_deployment=current), {"jwt": "upload"}, [ARCHIVE[OLD]]]
        with self.assertRaisesRegex(pages.MediaError, "missing"):
            publisher.publish(self.state, target, {})
        self.assertFalse(any(c.args[0].endswith("/deployments") for c in publisher.api.call_args_list))
