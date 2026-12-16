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
    def test_route_throttling_publishes_repaired_gallery_and_keeps_retryable_profile(self):
        race = {"id": 1, "visibility": "everyone", "sport_type": "Run", "workout_type": 1,
                "start_date_local": "2024-05-01T10:00:00Z", "total_elevation_gain": 120}
        run = {**race, "id": 2, "workout_type": 0}
        previous = {"track": False, "elevation": 120, "altitude": [4, 6], "profile_checked": "2024-01-01"}
        gallery = [{"thumb": "thumb", "url": "full"}]
        for throttled in ("track", "altitude"):
            responses = [] if throttled == "track" else [Mock(status_code=404, headers={})]
            responses.append(training.requests.HTTPError(response=Mock(status_code=429)))
            with (self.subTest(throttled=throttled), TemporaryDirectory(dir=".") as work,
                  patch.object(sync, "fetch_since", return_value=[race, run]),
                  patch.object(training, "fetch_description", return_value="Notes") as detail,
                  patch.object(training, "fetch_photos", return_value=gallery),
                  patch("tools.strava_routes.public_track", return_value=None),
                  patch.object(training.requests, "get", side_effect=responses)):
                root = Path(work)
                route = root / "site/_data/routes/1.json"
                route.parent.mkdir(parents=True)
                route.write_text(json.dumps(previous))
                sync.sync("test", root)
                detail.assert_called_once()
                self.assertEqual(json.loads(route.read_text()), previous)
                self.assertEqual(json.loads((root / "site/_data/races.json").read_text())[0]["photos"], gallery)

    def test_gallery_finishing_at_deadline_publishes_without_authenticated_route_requests(self):
        race = {"id": 1, "visibility": "everyone", "sport_type": "Run", "workout_type": 1,
                "start_date_local": "2024-05-01T10:00:00Z"}
        with (TemporaryDirectory(dir=".") as work, patch.object(sync, "fetch_since", return_value=[race]),
              patch.object(training.time, "monotonic", return_value=0) as clock,
              patch.object(training, "fetch_description", return_value="Notes"),
              patch("tools.strava_routes.public_track", return_value=None),
              patch.object(training.requests, "get", return_value=Mock(status_code=404)) as get):
            def finish_gallery(*args):
                clock.return_value = training.DETAIL_BUDGET_SECONDS + 1
                return []
            with patch.object(training, "fetch_photos", side_effect=finish_gallery):
                root = Path(work)
                sync.sync("test", root)
                get.assert_not_called()
                self.assertTrue((root / "site/_data/routes/1.json").exists())

    def test_gallery_precedes_routes_and_respects_the_listing_budget(self):
        race = {"id": 1, "visibility": "everyone", "sport_type": "Run", "workout_type": 1,
                "start_date_local": "2024-05-01T10:00:00Z"}
        for remaining in (54, 51):
            headers = {"X-ReadRateLimit-Limit": "100,1000", "X-ReadRateLimit-Usage": f"20,{1000 - remaining}"}
            responses = [Mock(status_code=200, headers={}, json=lambda: [race]),
                         Mock(status_code=200, headers=headers, json=lambda: []),
                         Mock(headers={}, json=lambda: race), Mock(headers={}, json=lambda: [])]
            with (self.subTest(remaining=remaining), TemporaryDirectory(dir=".") as work,
                  patch("tools.strava_routes.public_track", return_value=None),
                  patch.object(training.requests, "get", side_effect=responses) as fetch):
                root = Path(work)
                sync.sync("test", root)
                self.assertEqual([c.args[0].split("/")[-1] for c in fetch.call_args_list[2:]],
                                 ["1", "photos"] if remaining == 54 else [])
                [row] = json.loads((root / "site/training/history/2024-05.json").read_text())
                self.assertEqual("photos" in row, remaining == 54)
                route = json.loads((root / "site/_data/routes/1.json").read_text())
                self.assertNotIn("profile_checked", route)

    def test_one_window_reset_covers_multiple_galleries_without_more_headers(self):
        races = [{"id": aid, "visibility": "everyone", "sport_type": "Run", "workout_type": 1,
                  "start_date_local": "2024-05-01T10:00:00Z"} for aid in range(1, 4)]
        headers = {"X-ReadRateLimit-Limit": "100,1000", "X-ReadRateLimit-Usage": "85,944"}
        responses = [Mock(status_code=200, headers={}, json=lambda: races),
                     Mock(status_code=200, headers=headers, json=lambda: [])]
        responses += [Mock(headers={}, json=lambda: races[0]), Mock(headers={}, json=lambda: [])] * 2
        with (TemporaryDirectory(dir=".") as work,
              patch("tools.strava_routes.public_track", return_value={"start": None, "points": []}),
              patch.object(training.requests, "get", side_effect=responses), patch.object(training.time, "sleep") as sleep):
            root = Path(work)
            sync.sync("test", root)
            sleep.assert_called_once()
            rows = json.loads((root / "site/training/history/2024-05.json").read_text())
            self.assertEqual([r["id"] for r in rows if "photos" in r], ["1", "2"])

    def test_missing_race_gallery_precedes_unchecked_history_and_respects_removal(self):
        activity = {"sport_type": "Run", "visibility": "everyone", "athlete": {"id": 17}}
        race = {**activity, "id": 1, "workout_type": 1, "start_date": "2024-05-01T10:00:00Z"}
        run = {**activity, "id": 2, "start_date": "2025-05-01T10:00:00Z"}
        url = "https://dgtzuqphqg23d.cloudfront.net/race.jpg"
        photo = {"unique_id": "photo", "activity_id": 1, "athlete_id": 17, "source": 1}

        def get(endpoint, **kwargs):
            if endpoint.endswith("/photos"):
                size = kwargs["params"]["size"]
                return Mock(headers={}, json=lambda: [{**photo, "urls": {str(size): url}}])
            return Mock(headers={"X-ReadRateLimit-Limit": "100,1000", "X-ReadRateLimit-Usage": "20,850"},
                        json=lambda: {**activity, "description": "Notes"})

        with (TemporaryDirectory(dir=".") as work, patch.object(sync, "fetch_since", return_value=[run, race]),
              patch("tools.strava_routes.public_track", return_value={"start": None, "points": []}),
              patch.object(training.requests, "get", side_effect=get) as fetch):
            root = Path(work)
            archive = root / "site/training/history/2024-05.json"
            archive.parent.mkdir(parents=True)
            archive.write_text(json.dumps([{"id": "1", "description": "Notes", "checked": "2024-05-02"}]))
            sync.sync("test", root)
            self.assertTrue(fetch.call_args_list[0].args[0].endswith("/activities/1"))
            gallery = [{"thumb": url, "url": url}]
            self.assertEqual(json.loads(archive.read_text())[0]["photos"], gallery)
            races = root / "site/_data/races.json"
            self.assertEqual(json.loads(races.read_text())[0]["photos"], gallery)

            # A real change still needs verification; a now-hidden attachment must disappear.
            race["total_photo_count"] = 1
            photo["hidden"] = True
            sync.sync("test", root)
            self.assertEqual(json.loads(races.read_text())[0]["photos"], [])
            self.assertEqual(json.loads(archive.read_text())[0]["photos"], [])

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
