import json
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch

from tools import strava_routes as routes

GPX = b'''<gpx xmlns="http://www.topografix.com/GPX/1/1"><trk><trkseg>
<trkpt lat="55.0" lon="11.0"><ele>4</ele><time>2025-01-01T10:00:00Z</time></trkpt>
<trkpt lat="55.1" lon="11.1"><ele>8</ele><time>2025-01-01T10:03:00Z</time></trkpt>
</trkseg></trk></gpx>'''


class RoutesTest(unittest.TestCase):
    def test_all_public_race_links_are_fetched_and_every_file_reconciles(self):
        with (TemporaryDirectory(dir=".") as work, patch.object(routes, "public_track") as fetch,
              patch.object(routes, "altitude_profile", return_value=[4, 6, 8]) as profile):
            root = Path(work)
            data, posts = root / "site/_data", root / "site/blog_collections/_running"
            target, tracks = data / "routes", root / "site/assets/race-tracks"
            for dest in (posts, target, tracks):
                dest.mkdir(parents=True)
            for dest in (target, tracks):
                (dest / "77.json").write_text('{"legacy":"raw geometry"}')
            ids = ["1", "2", "3", "4", "5"]
            for i, suffix in zip(ids, ("", "/overview", "/", "/overview/", "")):
                (posts / f"{i}.md").write_text(f'---\nrace_results_strava: "https://www.strava.com/activities/{i}{suffix}"\n---\n')
            activities = [{"id": i, "visibility": "everyone", "timezone": "(GMT+01:00) Europe/Copenhagen"} for i in ids[:4]]
            activities.append({"id": 5, "visibility": "only_me"})
            fetch.side_effect = lambda aid: routes.track_from_public_gpx(GPX) if aid != "3" else None
            routes.sync_routes(root, activities, "test")
            self.assertEqual([c.args[0] for c in fetch.call_args_list], ids[:4])
            self.assertEqual(sorted(p.stem for p in tracks.glob("*.json")), ["1", "2", "4"])
            self.assertEqual(sorted(p.stem for p in target.glob("*.json")), ids[:4])
            self.assertEqual(json.loads((target / "3.json").read_text())["altitude"], [4, 6, 8])
            profile.assert_called_once_with("test", "3")
            track = json.loads((tracks / "2.json").read_text())
            self.assertEqual(track["points"], [[55, 11, None, 4, 0], [55.1, 11.1, None, 8, 180]])
            self.assertEqual(track["zone"], "Europe/Copenhagen")
            routes.sync_routes(root, [], "test")
            self.assertFalse(any(tracks.glob("*.json")))

    def test_does_not_reconstruct_hidden_segments(self):
        self.assertIsNone(routes.track_from_public_gpx(GPX.replace(b"</trkseg>", b"</trkseg><trkseg/>")))
        self.assertIsNone(routes.track_from_public_gpx(GPX.replace(b'lat="55.0"', b'lat="nan"')))

    def test_no_owner_or_ambient_token_or_login_redirect_on_export(self):
        with patch.object(routes.requests, "Session") as create:
            session = create.return_value.__enter__.return_value
            session.get.return_value.__enter__.return_value.status_code = 302
            self.assertIsNone(routes.public_track("1"))
            self.assertFalse(session.trust_env)
            self.assertFalse(session.get.call_args.kwargs["allow_redirects"])
            self.assertNotIn("headers", session.get.call_args.kwargs)
