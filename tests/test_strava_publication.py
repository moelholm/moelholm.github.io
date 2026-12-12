import json
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import Mock, patch

from tools.collection_utils import replace_paths
from tools import fetch_strava_activities as sync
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
        allowed_url = "https://dgtzuqphqg23d.cloudfront.net/photos/public.jpeg"
        def get(url, **kw):
            if url.endswith("/activities/1"):
                return Mock(json=lambda: {**public, "description": "Notes"})
            self.assertTrue(url.endswith("/1/photos"), "Importer must not download CDN image bytes")
            size = kw["params"]["size"]
            photo = {"unique_id": "matched", "activity_id": 1, "athlete_id": 17, "source": 1,
                     "urls": {str(size): allowed_url + f"?size={size}"}}
            unmatched = {**photo, "unique_id": f"unmatched-{size}"}
            return Mock(json=lambda: [unmatched, photo, {**photo, "activity_id": 2}, {**photo, "hidden": True},
                                      {**photo, "visibility": "only_me"}, {**photo, "activity_visibility": None},
                                      {**photo, "unique_id": "other", "athlete_id": 42},
                                      {**photo, "unique_id": "third-party", "source": 2},
                                      {**photo, "unique_id": "hidden", "hidden": True},
                                      {**photo, "unique_id": "restricted", "visibility": "only_me"},
                                      {"urls": photo["urls"]}])

        with (TemporaryDirectory(dir=".") as work, patch.object(sync, "fetch_since", return_value=rows) as listing,
              patch.object(sync, "fetch_activity_detail", return_value=public) as detail,
              patch.object(sync.requests, "get", side_effect=get) as fetch):
            root = Path(work)
            data = root / "site/_data"
            data.mkdir(parents=True)
            sync.sync("test", root)
            self.assertEqual([c.args[1] for c in detail.call_args_list], ["1"])
            assets = root / "site/assets/activities_media"
            self.assertFalse(list(assets.rglob("*.jpg")))
            entries = root / "site/blog_collections/_activities"
            entry = entries / "2026-12-10-1.md"
            original = entry.read_text()
            media = json.loads(next(line[7:] for line in original.splitlines() if line.startswith("media: ")))
            self.assertEqual(media, [{"thumb": allowed_url + "?size=400", "url": allowed_url + "?size=5000",
                                      "alt": public["name"]}])
            # The activity in the recent collection still gets its description and photos in the model.
            row = json.loads((data / "training.json").read_text())[0]
            self.assertEqual((row["description"], row["photos"]), ("Notes", [{k: v for k, v in media[0].items() if k != "alt"}]))
            # Failure must not be interpreted as a complete empty snapshot.
            listing.side_effect = RuntimeError("listing failed")
            with self.assertRaises(RuntimeError):
                sync.sync("test", root)
            self.assertEqual(entry.read_text(), original)
            listing.side_effect = None
            detail.return_value = {"id": 1, "visibility": "only_me"}
            fetch.reset_mock()
            with patch.object(sync, "sync_routes", side_effect=RuntimeError("GPX service unavailable")):
                with self.assertRaises(RuntimeError):
                    sync.sync("test", root)
            self.assertEqual(entry.read_text(), original)
            sync.sync("test", root)
            self.assertFalse(list(assets.rglob("*.jpg")))
            self.assertEqual([p.name for p in entries.glob("*.md")], ["meta.md"])
            self.assertEqual(json.loads((data / "training.json").read_text()), [])
            fetch.assert_not_called()
