import json
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import Mock, patch

from tools import strava_routes as routes

GPX = b'''<gpx xmlns="http://www.topografix.com/GPX/1/1"><trk><trkseg>
<trkpt lat="55.0" lon="11.0"><ele>4</ele><time>2025-01-01T10:00:00Z</time></trkpt>
<trkpt lat="55.1" lon="11.1"><ele>8</ele><time>2025-01-01T10:03:00Z</time></trkpt>
</trkseg></trk></gpx>'''


class RoutesTest(unittest.TestCase):
    def test_deferred_refresh_keeps_an_unchanged_profile_without_marking_it_fresh(self):
        race = {"id": 1, "visibility": "everyone", "workout_type": 1, "total_elevation_gain": 120}
        with (TemporaryDirectory(dir=".") as work, patch.object(routes, "public_track", return_value=None),
              patch.object(routes.requests, "get") as get):
            root = Path(work)
            path = root / "site/_data/routes/1.json"
            path.parent.mkdir(parents=True)
            previous = {"track": False, "elevation": 120, "altitude": [4, 6, 8], "profile_checked": "2024-01-01"}
            path.write_text(json.dumps(previous))
            routes.sync_routes(root, [race], "test", quota={"left": (80, 150)})
            self.assertEqual(json.loads(path.read_text()), previous)
            race["total_elevation_gain"] = 130
            routes.sync_routes(root, [race], "test", quota={"left": (80, 150)})
            self.assertNotIn("altitude", json.loads(path.read_text()))
            get.assert_not_called()

    def test_route_reads_stop_at_either_reserve_and_retry_deferred_altitude(self):
        race = {"id": 1, "visibility": "everyone", "workout_type": 1}
        for left in [(16, 500), (80, 151)]:
            with (self.subTest(left=left), TemporaryDirectory(dir=".") as work,
                  patch.object(routes, "public_track", return_value=None),
                  patch.object(routes.requests, "get", return_value=Mock(status_code=404, headers={})) as get):
                root = Path(work)
                routes.sync_routes(root, [race], "test", quota={"left": left})
                get.assert_called_once()
                path = root / "site/_data/routes/1.json"
                self.assertNotIn("profile_checked", json.loads(path.read_text()))
                routes.sync_routes(root, [race], "test", quota={"left": (80, 500)})
                self.assertIn("profile_checked", json.loads(path.read_text()))

    def test_only_public_strava_races_are_fetched_and_every_file_reconciles(self):
        with (TemporaryDirectory(dir=".") as work, patch.object(routes, "public_track") as fetch,
              patch.object(routes, "owner_track", return_value=None),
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
            activities = [{"id": i, "visibility": "everyone", "workout_type": 1,
                           "timezone": "(GMT+01:00) Europe/Copenhagen"} for i in ids[:4]]
            activities.append({"id": 5, "visibility": "only_me", "workout_type": 1})
            # The Strava race flag decides; a report link alone (8) adds nothing.
            activities += [{"id": 6, "visibility": "everyone", "workout_type": 1},
                           {"id": 7, "visibility": "only_me", "workout_type": 1},
                           {"id": 8, "visibility": "everyone", "workout_type": 0}]
            (posts / "8.md").write_text('---\nrace_results_strava: "https://www.strava.com/activities/8"\n---\n')
            fetch.side_effect = lambda aid: routes.track_from_public_gpx(GPX) if aid != "3" else None
            routes.sync_routes(root, activities, "test")
            self.assertEqual([c.args[0] for c in fetch.call_args_list], ids[:4] + ["6"])
            self.assertEqual(sorted(p.stem for p in tracks.glob("*.json")), ["1", "2", "4", "6"])
            self.assertEqual(sorted(p.stem for p in target.glob("*.json")), ids[:4] + ["6"])
            self.assertEqual(json.loads((target / "3.json").read_text())["altitude"], [4, 6, 8])
            profile.assert_called_once_with("test", "3", None)
            track = json.loads((tracks / "2.json").read_text())
            self.assertEqual(track["points"], [[55, 11, None, 4, 0], [55.1, 11.1, None, 8, 180]])
            self.assertEqual(track["zone"], "Europe/Copenhagen")
            # An activity edited upstream (here: cropped) gets its track fetched again; the others are reused.
            fetch.reset_mock()
            activities[1]["distance"] = 4200
            routes.sync_routes(root, activities, "test")
            self.assertEqual([c.args[0] for c in fetch.call_args_list], ["2", "3"])
            routes.sync_routes(root, [], "test")
            self.assertFalse(any(tracks.glob("*.json")))

    def test_owner_streams_become_a_track_when_gpx_export_needs_login(self):
        response = Mock(status_code=200)
        response.json.return_value = {"latlng": {"data": [[55.0, 11.0], [55.1, 11.1], [55.2, 11.2]]},
                                      "distance": {"data": [0, 400.4, 800]},
                                      "altitude": {"data": [4.2, 6.0, 8.0]}, "time": {"data": [0, 90, 180]}}
        with patch.object(routes.requests, "get", return_value=response):
            track = routes.owner_track("test", "1")
        self.assertEqual(track["points"], [[55.0, 11.0, 0, 4, 0], [55.1, 11.1, 400, 6, 90], [55.2, 11.2, 800, 8, 180]])
        response.json.return_value = {"latlng": {"data": [[55.0, 11.0], [95.0, 11.0]]}}
        with patch.object(routes.requests, "get", return_value=response):
            self.assertIsNone(routes.owner_track("test", "1"))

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
