import json
import unittest
from datetime import date, datetime, timezone
from pathlib import Path
from unittest.mock import patch

from tools import strava_training as training


class TrainingSyncTest(unittest.TestCase):
    def test_backfill_once_then_roll_over_without_historical_photo_requests(self):
        files = {}
        rows = [
            {"id": i, "start_date_local": day + "T06:00:00Z", "sport_type": "Run", "total_photo_count": 1}
            for i, day in enumerate(["2024-12-31", "2025-01-01", "2026-06-13", "2026-12-12"])
        ]
        root = Path("repo")
        with (patch.object(Path, "exists", lambda p: p.name in files),
              patch.object(Path, "read_text", lambda p, **kw: files[p.name]),
              patch.object(Path, "write_text", lambda p, text, **kw: files.update({p.name: text})),
              patch.object(Path, "mkdir"),
              patch.object(training, "fetch_since", return_value=rows) as fetch,
              patch.object(training, "fetch_photos", return_value=["https://photo"]) as photos):
            def sync(day):
                training.sync_training("token", root, lambda msg: None, today=day)
                return json.loads(files["training_history.json"])

            first = sync(date(2026, 12, 12))
            self.assertEqual(fetch.call_args.args[1], int(datetime(2024, 12, 31, tzinfo=timezone.utc).timestamp()))
            self.assertEqual([e["id"] for e in first["activities"]], ["1"])
            self.assertEqual([c.args[1] for c in photos.call_args_list], ["3", "2"])
            # A skipped sync still covers every day newly crossing the cutoff.
            fetch.return_value = rows[2:]
            second = sync(date(2026, 12, 15))
            self.assertEqual(fetch.call_args.args[1], int(datetime(2026, 6, 12, tzinfo=timezone.utc).timestamp()))
            self.assertEqual([e["id"] for e in second["activities"]], ["2", "1"])
            self.assertEqual(second["activities"][0]["photos"], ["https://photo"])
            self.assertEqual([e["id"] for e in json.loads(files["training.json"])], ["3"])
            self.assertEqual(photos.call_count, 2)
