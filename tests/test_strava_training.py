import json
import unittest
from datetime import date
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import Mock, patch

from tools import strava_training as training


class TrainingSyncTest(unittest.TestCase):
    def test_short_pages_are_not_end_of_archive_and_invalid_pages_fail(self):
        batches = [[{"id": 1, "visibility": "followers_only"}], [{"id": 2, "visibility": "everyone"}], []]
        with patch.object(training.requests, "get", side_effect=[Mock(status_code=200, json=lambda b=b: b) for b in batches]):
            self.assertEqual([a["id"] for a in training.fetch_since("test", 0)], [2])
        with patch.object(training.requests, "get", return_value=Mock(status_code=200, json=lambda: {})):
            with self.assertRaises(RuntimeError):
                training.fetch_since("test", 0)

    def test_reconciles_every_previous_row_and_never_reuses_photo_urls(self):
        rows = [{"id": i + 1, "start_date_local": day + "T06:00:00Z", "sport_type": "Run",
                 "total_photo_count": 1, "visibility": "everyone"}
                for i, day in enumerate(["2024-12-31", "2025-01-01", "2025-02-01", "2026-12-11", "2026-12-12"])]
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
            self.assertEqual([e["id"] for e in old], ["3", "2"])
            self.assertTrue(all("photos" not in e for e in old))
            self.assertEqual([e["id"] for e in recent], ["5", "4"])
            photos.reset_mock()
            photos.return_value = []
            # Archive row deleted, another became followers-only; recent photo replaced at same count.
            recent, old = sync([{**rows[1], "visibility": "followers_only"}, {**rows[3], "private": True}, rows[4]])
            self.assertEqual(old, [])
            self.assertEqual([(e["id"], e["photos"], e["photo_count"]) for e in recent], [("5", [], 0)])
            self.assertEqual([c.args[1]["id"] for c in photos.call_args_list], [5])
            self.assertEqual(sync([]), ([], []))
