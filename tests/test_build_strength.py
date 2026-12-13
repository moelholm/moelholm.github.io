import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from tools import build_strength as strength


class StrengthTests(unittest.TestCase):
    def test_working_totals_use_only_working_reps_with_external_load_for_volume(self):
        workout = strength.parse("Bench\nSet 1: 20 kg x 10 [Warm-up]\nSet 2: 40 kg x 5\n"
                                 "Press\nSet 1: 10 lb x 2 [Drop]\nCarry\nSet 1: 20 kg - 45m\nPull Up\nSet 1: 6 reps\n"
                                 "Pull Up (Assisted)\nSet 1: 15 kg x 4")
        totals = strength.working_totals(workout)
        self.assertEqual(totals["sets"], 5)
        self.assertAlmostEqual(totals["kg"], 200 + 20 * 0.45359237)
        self.assertEqual(strength.working_totals(strength.parse("Carry\nSet 1: 20 kg - 45m")), {"sets": 1, "kg": None, "lifts": {}})

    def test_best_estimate_per_lift_points_to_the_eligible_set(self):
        result = strength.working_totals(strength.parse(
            "Squat\nSet 1: 130 kg x 2 [Warm-up]\nSet 2: 100 kg x 1\nSet 3: 95 kg x 4\nSet 4: 90 kg x 11\n"
            "Pause Squat\nSet 1: 200 lb x 1\nAssisted pull up\nSet 1: 10 kg x 5"))["lifts"]
        self.assertEqual(set(result), {"Squat", "Pause Squat"})
        self.assertEqual(result["Squat"]["estimate"]["set"]["number"], 3)
        self.assertAlmostEqual(result["Squat"]["estimate"]["kg"], 95 * (1 + 4/30))
        self.assertAlmostEqual(result["Pause Squat"]["weight"]["kg"], 200 * 0.45359237)
        self.assertEqual(result["Squat"]["weight"]["kg"], 100)
        self.assertEqual(result["Squat"]["volume"]["kg"], 990)
        self.assertEqual(result["Squat"]["volume"]["set"]["number"], 4)

    def test_sets_and_notes(self):
        result = strength.parse('Yesterday\nSet 1: 80 kg x 4\nLogged with hevyapp.com\n'
                                'New squat\n“Next week:\nSet 1: 60 kg x 5\nAim for six”\nSet 1: 42,5 KG × 4 [Warm-up]\n'
                                'Felt easy\nSET 2: 50 kg x 3 @ 8,5 RPE\nPull Up\nSet 1: 8 reps\n'
                                'Carry\nSet 1: 20 lb - 45m\nSet 2: changed format\nNext time 50m')
        self.assertEqual(result["status"], "partial")
        squat, pull, carry = result["exercises"]
        self.assertEqual(squat["name"], "New squat")
        self.assertEqual(squat["sets"], [
            dict(number=1, weight=42.5, weightUnit="kg", reps=4, type="warm-up"),
            dict(number=2, weight=50, weightUnit="kg", reps=3, rpe=8.5)])
        self.assertEqual(pull["sets"], [dict(number=1, reps=8)])
        self.assertEqual(carry["sets"], [dict(number=1, weight=20, weightUnit="lb", distance=45, distanceUnit="m"),
                                         dict(raw="Set 2: changed format")])
        self.assertEqual(strength.parse("Logged with hevyapp.com\nnew format")["status"], "unparsed")
        self.assertIsNone(strength.parse("Ordinary session notes"))

    def test_reuses_only_current_public_descriptions_and_rebuilds_after_edits(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            source, out, cache = root / "site", root / "build", root / "cache.json"
            recent = source / "_data/training.json"
            recent.parent.mkdir(parents=True)
            row = dict(id="1", date="2026-12-01", sport="workout", public=True,
                       description="Deadlift\nSet 1: 80 kg x 2")
            def run(rows):
                raw = json.dumps(rows)
                recent.write_text(raw)
                strength.build(source, out, cache)
                self.assertEqual(recent.read_text(), raw)
            run([row, dict(row, id="2", public=False), dict(row, id="3", public=None)])
            month = out / "2026-12.json"
            self.assertEqual(list(json.loads(month.read_text())), ["1"])
            self.assertEqual(json.loads((out / "records.json").read_text())["Deadlift"]["weight"]["id"], "1")
            with patch.object(strength, "parse", wraps=strength.parse) as parse:
                run([row])
                parse.assert_not_called()
                run([dict(row, description="Carry\nSet 1: 80 kg - 40m")])
                parse.assert_called_once()
            self.assertEqual(json.loads(month.read_text())["1"]["workout"]["exercises"][0]["name"], "Carry")
            run([])
            self.assertFalse(month.exists())
            self.assertEqual(json.loads((out / "records.json").read_text()), {})
            self.assertEqual(json.loads(cache.read_text())["results"], {})
