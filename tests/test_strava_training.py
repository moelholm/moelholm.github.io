import json
import unittest
from datetime import date
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import Mock, patch

from tools import strava_training as training


class TrainingSyncTest(unittest.TestCase):
    def setUp(self):
        self.describe = patch.object(training, "fetch_description", return_value="Notes").start()
        self.addCleanup(patch.stopall)

    def test_old_galleries_refetch_on_count_change_and_recent_ones_every_sync(self):
        with TemporaryDirectory(dir=".") as work, \
                patch.object(training, "fetch_photos", return_value=[{"thumb": "small", "url": "large"}]) as photos:
            root = Path(work)
            rows = [{"id": 1, "start_date_local": "2026-05-30T06:00:00Z", "sport_type": "Run", "total_photo_count": 1,
                     "visibility": "everyone"},
                    {"id": 2, "start_date_local": "2026-12-10T06:00:00Z", "sport_type": "Run", "total_photo_count": 1,
                     "visibility": "everyone"}]
            def sync(today=date(2026, 12, 12)):
                self.describe.reset_mock()
                photos.reset_mock()
                training.sync_training("test", root, today=today, activities=rows, previous_site=root / "site",
                                       log=lambda *_: None)
                old = json.loads((root / "site/training/history/2026-05.json").read_text())
                return old + json.loads((root / "site/_data/training.json").read_text())
            first = sync()
            self.assertEqual([(r["description"], r["photos"]) for r in first], [("Notes", photos.return_value)] * 2)
            self.assertEqual(photos.call_count, 2)
            # Recent activities are reread in full, so a replaced photo arrives; old ones only with spare quota.
            photos.return_value = [{"thumb": "new", "url": "new-large"}]
            def short_window(headers, activity, quota):
                quota["left"] = (0, 900)
                return "Notes"
            self.describe.side_effect = short_window
            second = sync(date(2026, 12, 13))
            self.describe.side_effect = None
            self.assertEqual(([c.args[1]["id"] for c in self.describe.call_args_list],
                              [c.args[1]["id"] for c in photos.call_args_list]), ([2], [2]))
            self.assertEqual([r["photos"][0]["thumb"] for r in second], ["small", "new"])
            rows[0]["total_photo_count"] = 2
            sync(date(2026, 12, 13))
            self.assertEqual([c.args[1]["id"] for c in photos.call_args_list], [2, 1])
            rows[0]["total_photo_count"] = 0
            self.assertEqual(sync(date(2026, 12, 13))[0]["photos"], photos.return_value)
            photos.return_value = []
            self.assertNotIn("photos", sync(date(2026, 12, 13))[0])

    def test_hevy_gallery_is_checked_even_without_a_listing_count(self):
        self.describe.return_value = "Logged with hevyapp.com\n\nFarmers Walk"
        activity = {"id": 1, "sport_type": "Workout", "visibility": "everyone",
                    "start_date_local": "2026-12-12T06:00:00Z", "total_photo_count": 0}
        gallery = [{"thumb": "small", "url": "large"}]
        with TemporaryDirectory(dir=".") as work, patch.object(training, "fetch_photos", side_effect=[gallery, []]):
            root = Path(work)
            for expected in [gallery, []]:
                training.sync_training("test", root, today=date(2026, 12, 12), activities=[activity],
                                       previous_site=root / "site", log=lambda *_: None)
                row = json.loads((root / "site/_data/training.json").read_text())[0]
                self.assertEqual(row["photos"], expected)

    def test_zero_count_race_verifies_its_gallery_once_even_when_empty(self):
        race = {"id": 1, "sport_type": "Run", "visibility": "everyone",
                "start_date_local": "2026-05-30T06:00:00Z", "total_photo_count": 2}
        run = {**race, "id": 2, "total_photo_count": 0}
        gallery = [{"thumb": "small", "url": "large"}]
        with TemporaryDirectory(dir=".") as work, patch.object(training, "fetch_photos", return_value=gallery) as photos:
            root = Path(work)
            def sync():
                training.sync_training("test", root, today=date(2026, 12, 12), activities=[run, race],
                                       previous_site=root / "site", race_ids={"1"}, log=lambda *_: None)
                return json.loads((root / "site/_data/races.json").read_text())[0]["photos"]
            self.assertEqual(sync(), gallery)
            race["total_photo_count"] = 0
            self.assertEqual(sync(), gallery)
            photos.return_value = []
            self.assertEqual(sync(), [])
            # Once verified empty, the race must not block the rest of the backfill.
            run["id"] = 3
            def exhaust_daily_budget(headers, activity, quota):
                quota["left"] = (90, 150)
                return "Notes"
            self.describe.side_effect = exhaust_daily_budget
            self.assertEqual(sync(), [])
            self.assertEqual(self.describe.call_args.args[1]["id"], 3)
            self.assertEqual([call.args[1]["id"] for call in photos.call_args_list], [1, 1, 1])

    def test_activity_made_private_during_the_sync_aborts_the_export(self):
        self.describe.side_effect = training.AudienceRevoked("no longer public")
        with TemporaryDirectory(dir=".") as work:
            root = Path(work)
            rows = [{"id": 1, "start_date_local": "2026-12-10T06:00:00Z", "sport_type": "Run", "visibility": "everyone"}]
            with self.assertRaises(training.AudienceRevoked):
                training.sync_training("test", root, today=date(2026, 12, 12), activities=rows, log=lambda *_: None)
            self.assertFalse((root / "site/_data/training.json").exists())

    def test_backfill_waits_for_the_next_quota_window_and_keeps_a_daily_reserve(self):
        left = iter([(15, 900), (90, 900), (90, 150)])
        def describe(headers, activity, quota):
            quota["left"] = next(left)
            return "Notes"
        self.describe.side_effect = describe
        with TemporaryDirectory(dir=".") as work, patch.object(training.time, "sleep") as sleep:
            root = Path(work)
            rows = [{"id": i, "start_date_local": "2026-05-30T06:00:00Z", "sport_type": "Run",
                     "visibility": "everyone"} for i in range(1, 5)]
            training.sync_training("test", root, today=date(2026, 12, 12), activities=rows, log=lambda *_: None)
            history = json.loads((root / "site/training/history/2026-05.json").read_text())
        self.assertEqual(self.describe.call_count, 3)
        sleep.assert_called_once()
        self.assertEqual(sum("description" in r for r in history), 3)

    def test_race_gaps_use_limited_quota_before_recent_refreshes_without_starving_the_next_listing(self):
        activities = [{"id": i, "start_date_local": day + "T06:00:00Z", "sport_type": "Run",
                       "visibility": "everyone"} for i, day in enumerate(
                           ["2026-05-03", "2026-05-02", "2026-05-01", "2026-12-12"], start=1)]
        gallery = [{"thumb": "small", "url": "large"}]
        def fetch(headers, activity, quota):
            quota["left"] = (70, 53 if activity["id"] == 1 else 50)
            return gallery
        with TemporaryDirectory(dir=".") as work, patch.object(training, "fetch_photos", side_effect=fetch):
            root = Path(work)
            log = []
            training.sync_training("test", root, today=date(2026, 12, 12), activities=activities,
                                   race_ids={"1", "2", "3"}, log=log.append)
            races = json.loads((root / "site/_data/races.json").read_text())
            self.assertEqual([r["photos"] for r in races], [gallery, gallery, []])
            self.assertEqual([c.args[1]["id"] for c in self.describe.call_args_list], [1, 2])
            self.assertTrue(any("daily" in entry and "50" in entry for entry in log))

    def test_backfill_stops_before_the_access_token_expires(self):
        clock = iter([1000.0, 1000.0, 1000.0, 1000.0 + 3600])
        with TemporaryDirectory(dir=".") as work, \
                patch.object(training.time, "monotonic", side_effect=lambda: next(clock)), \
                patch.object(training.time, "time", return_value=50_000.0):
            root = Path(work)
            rows = [{"id": i, "start_date_local": "2026-05-30T06:00:00Z", "sport_type": "Run",
                     "visibility": "everyone"} for i in range(1, 5)]
            # One hour of token left: the second check is past expiry minus the margin, so the run ends and publishes.
            training.sync_training("test", root, today=date(2026, 12, 12), activities=rows, log=lambda *_: None,
                                   token_expires_at=50_000 + 3600)
            history = json.loads((root / "site/training/history/2026-05.json").read_text())
        self.assertEqual(self.describe.call_count, 2)
        self.assertEqual(sum("description" in r for r in history), 2)

    def test_rows_use_the_source_neutral_activity_model(self):
        rows = [{"id": 7, "name": "Tempo", "start_date_local": "2026-12-01T06:00:00Z", "sport_type": "TrailRun",
                 "visibility": "everyone", "workout_type": 3, "distance": 10000.4, "elapsed_time": 3700,
                 "moving_time": 3600, "kudos_count": 4},
                {"id": 8, "start_date_local": "2026-12-02T06:00:00Z", "sport_type": "WeightTraining",
                 "visibility": "everyone", "workout_type": 3},
                {"id": 9, "start_date_local": "2026-12-03T06:00:00Z", "sport_type": "GravelRide", "visibility": "everyone"}]
        with TemporaryDirectory(dir=".") as work:
            root = Path(work)
            training.sync_training("test", root, today=date(2026, 12, 12), activities=rows)
            out = {r["id"]: r for r in json.loads((root / "site/_data/training.json").read_text())}
        for r in out.values():
            self.assertEqual((r.pop("description"), r.pop("checked")), ("Notes", "2026-12-12"))
        self.assertEqual(out["7"], {"id": "7", "source": "strava", "url": "https://www.strava.com/activities/7",
                                    "public": True, "non_training": False, "name": "Tempo", "date": "2026-12-01",
                                    "time": "06:00", "sport": "trail_run", "distance": 10000, "elevation": 0,
                                    "moving": 3600, "elapsed": 3700, "likes": 4, "run_type": "workout"})
        self.assertEqual((out["8"]["sport"], "run_type" in out["8"]), ("strength", False))
        self.assertEqual(out["9"]["sport"], "gravel_ride")
        self.assertNotIn("commute", out["9"])

    def test_photo_cache_from_files_before_the_neutral_model_is_reused(self):
        with TemporaryDirectory(dir=".") as work, patch.object(training, "fetch_photos") as fetch:
            root = Path(work)
            old = root / "site/training/history/2026-05.json"
            old.parent.mkdir(parents=True)
            old.write_text(json.dumps([{"id": "1", "photos": [{"thumb": "s", "url": "l"}],
                                        "photos_checked": "2026-12-11", "source_photo_count": 1}]))
            rows = [{"id": 1, "start_date_local": "2026-05-30T06:00:00Z", "sport_type": "Run",
                     "total_photo_count": 1, "visibility": "everyone"}]
            training.sync_training("test", root, today=date(2026, 12, 11), activities=rows, previous_site=root / "site")
            row = json.loads(old.read_text())[0]
        fetch.assert_not_called()
        self.assertEqual((row["photos"], row["photo_count"], "source_photo_count" in row), ([{"thumb": "s", "url": "l"}], 1, False))

    def test_races_are_exported_with_elapsed_time_start_and_photos(self):
        rows = [{"id": 1, "name": "Mors 100", "start_date_local": "2026-05-30T06:00:00Z", "sport_type": "Run",
                 "visibility": "everyone", "workout_type": 1, "elapsed_time": 64000, "moving_time": 60000,
                 "start_latlng": [56.79123, 8.86789], "total_photo_count": 1},
                {"id": 2, "start_date_local": "2026-05-31T06:00:00Z", "sport_type": "Run", "visibility": "everyone"}]
        with TemporaryDirectory(dir=".") as work, patch.object(training, "fetch_photos", return_value=[{"thumb": "s", "url": "l"}]):
            root = Path(work)
            training.sync_training("test", root, today=date(2026, 12, 12), activities=rows, race_ids={"1"})
            races = json.loads((root / "site/_data/races.json").read_text())
        self.assertEqual([(r["id"], r["elapsed"], r["moving"], r["start"], r["photos"]) for r in races],
                         [("1", 64000, 60000, [56.791, 8.868], [{"thumb": "s", "url": "l"}])])

    def test_one_unreadable_response_does_not_block_other_activities(self):
        with TemporaryDirectory(dir=".") as work, patch.object(training, "fetch_photos",
                                                               side_effect=[ValueError(), [{"thumb": "s", "url": "l"}]]):
            root = Path(work)
            rows = [{"id": i, "start_date_local": "2026-05-30T06:00:00Z", "sport_type": "Run",
                     "total_photo_count": 1, "visibility": "everyone"} for i in [1, 2]]
            training.sync_training("test", root, today=date(2026, 12, 12), activities=rows, previous_site=root / "site")
            history = json.loads((root / "site/training/history/2026-05.json").read_text())
            self.assertEqual([r.get("photos") for r in history], [None, [{"thumb": "s", "url": "l"}]])
            self.assertNotIn("checked", history[0])

    def test_short_pages_are_not_end_of_archive_and_invalid_pages_fail(self):
        batches = [[{"id": 1, "visibility": "followers_only", "start_date": "2022-03-01T06:00:00Z"}],
                   [{"id": 2, "visibility": "everyone"}], []]
        logged = []
        with patch.object(training.requests, "get", side_effect=[Mock(status_code=200, json=lambda b=b: b) for b in batches]):
            self.assertEqual([a["id"] for a in training.fetch_since("test", 0, logged.append)], [2])
        self.assertEqual(logged, ["Skipped non-public Strava activities: 2022 followers_only: 1"])
        with patch.object(training.requests, "get", return_value=Mock(status_code=200, json=lambda: {})):
            with self.assertRaises(RuntimeError):
                training.fetch_since("test", 0)

    def test_reconciles_every_previous_row_and_never_reuses_photo_urls(self):
        rows = [{"id": i + 1, "start_date_local": day + "T06:00:00Z", "sport_type": "Run",
                 "total_photo_count": 1, "visibility": "everyone"}
                for i, day in enumerate(["2024-12-31", "2025-01-01", "2025-02-01", "2026-12-11", "2026-12-12"])]
        rows[0].update(sport_type="Ride", commute=True)
        with TemporaryDirectory(dir=".") as work, patch.object(training, "fetch_photos") as photos:
            root = Path(work)
            data = root / "site/_data"
            photos.return_value = ["https://example.test/old.jpg"]
            def sync(activities):
                training.sync_training("test", root, activities=activities, today=date(2026, 12, 12))
                manifest = json.loads((data / "training_history.json").read_text())
                shards = sorted((root / "site/training/history").glob("*.json"), reverse=True)
                self.assertEqual([p.stem for p in shards], manifest["months"])
                old = []
                for shard in shards:
                    records = json.loads(shard.read_text())
                    self.assertTrue(all(r["date"][:7] == shard.stem for r in records))
                    old.extend(records)
                self.assertEqual(manifest["by_id"], {r["id"]: r["date"][:7] for r in old})
                return json.loads((data / "training.json").read_text()), old
            recent, old = sync(rows)
            self.assertEqual([e["id"] for e in old], ["3", "2", "1"])
            self.assertTrue(old[-1]["non_training"])
            self.assertIs(old[-1]["commute"], True)
            self.assertTrue(all(e["photos"] == photos.return_value for e in old))
            self.assertEqual([e["id"] for e in recent], ["5", "4"])
            photos.reset_mock()
            photos.return_value = []
            # Archive row deleted, another became followers-only; recent photo replaced at same count.
            recent, old = sync([{**rows[1], "visibility": "followers_only"}, {**rows[3], "private": True}, rows[4]])
            self.assertEqual(old, [])
            self.assertEqual([(e["id"], e["photos"]) for e in recent], [("5", [])])
            self.assertEqual([c.args[1]["id"] for c in photos.call_args_list], [5])
            self.assertEqual(sync([]), ([], []))
