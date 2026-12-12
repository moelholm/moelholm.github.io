import json
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import Mock, patch

from tools.collection_utils import replace_paths
from tools import fetch_strava_activities as sync
from tools import strava_training as training
from tools.strava_publication import is_public


class PublicationTest(unittest.TestCase):
    def test_paired_output_rollback(self):
        with TemporaryDirectory(dir=".") as work:
            root = Path(work)
            for name in ("fresh", "collection", "media"):
                (root / name).write_text(name)
            with self.assertRaises(FileNotFoundError):
                replace_paths([(root / "fresh", root / "collection"), (root / "missing", root / "media")], root)
            self.assertEqual((root / "collection").read_text(), "collection")
            self.assertEqual((root / "media").read_text(), "media")

    def test_public_requires_explicit_audience_and_no_conflicting_privacy(self):
        self.assertTrue(is_public({"visibility": "everyone"}))
        for item in ({}, {"private": False}, {"visibility": None}, {"visibility": "followers_only"},
                     {"visibility": "only_me"}, {"visibility": "everyone", "private": True}):
            self.assertFalse(is_public(item))

    def test_checked_recent_activity_and_photos_then_revoke_or_fail(self):
        public = {"id": 1, "visibility": "everyone", "start_date": "2026-12-10T10:30:00Z",
                  "sport_type": "Run", "total_photo_count": 1, "athlete": {"id": 17}, "name": 'Quoted "run"'}
        rows = [public, {**public, "id": 2, "visibility": "followers_only"}, {"id": 3, "private": False},
                {**public, "id": 4, "visibility": None}]
        detail = {}
        allowed_url = "https://dgtzuqphqg23d.cloudfront.net/photos/public.jpeg"
        def get(url, **kw):
            if url.endswith("/activities/1"):
                return Mock(headers={}, json=lambda: {**public, "description": "Notes", **detail})
            self.assertTrue(url.endswith("/1/photos"), "Importer must not download CDN image bytes")
            size = kw["params"]["size"]
            photo = {"unique_id": "matched", "activity_id": 1, "athlete_id": 17, "source": 1,
                     "urls": {str(size): allowed_url + f"?size={size}"}}
            unmatched = {**photo, "unique_id": f"unmatched-{size}"}
            return Mock(headers={}, json=lambda: [unmatched, photo, {**photo, "activity_id": 2}, {**photo, "hidden": True},
                                      {**photo, "visibility": "only_me"}, {**photo, "activity_visibility": None},
                                      {**photo, "unique_id": "other", "athlete_id": 42},
                                      {**photo, "unique_id": "third-party", "source": 2},
                                      {**photo, "unique_id": "hidden", "hidden": True},
                                      {**photo, "unique_id": "restricted", "visibility": "only_me"},
                                      {"urls": photo["urls"]}])

        with (TemporaryDirectory(dir=".") as work, patch.object(sync, "fetch_since", return_value=rows) as listing,
              patch.object(training.requests, "get", side_effect=get) as fetch):
            root = Path(work)
            data = root / "site/_data"
            data.mkdir(parents=True)
            sync.sync("test", root)
            self.assertFalse(list(root.rglob("*.jpg")))
            self.assertFalse((root / "site/blog_collections").exists())
            [row] = json.loads((data / "training.json").read_text())
            self.assertEqual((row["id"], row["description"], row["photos"]),
                             ("1", "Notes", [{"thumb": allowed_url + "?size=400", "url": allowed_url + "?size=5000"}]))
            original = (data / "training.json").read_text()
            # Failure must not be interpreted as a complete empty snapshot.
            listing.side_effect = RuntimeError("listing failed")
            with self.assertRaises(RuntimeError):
                sync.sync("test", root)
            listing.side_effect = None
            with patch.object(sync, "sync_routes", side_effect=RuntimeError("GPX service unavailable")):
                with self.assertRaises(RuntimeError):
                    sync.sync("test", root)
            # An activity made private between the listing and its detail aborts the export.
            detail["visibility"] = "only_me"
            with self.assertRaises(training.AudienceRevoked):
                sync.sync("test", root)
            self.assertEqual((data / "training.json").read_text(), original)
            # Once the listing no longer shows it, it is removed without any further reads.
            listing.return_value = rows[1:]
            fetch.reset_mock()
            sync.sync("test", root)
            self.assertEqual(json.loads((data / "training.json").read_text()), [])
            fetch.assert_not_called()
