import io
import json
import unittest
from contextlib import redirect_stderr
from datetime import datetime, timedelta, timezone
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import Mock, patch
from zipfile import ZipFile

from garmin_fit_sdk import Encoder

from tools import fetch_garmin_activities as importer
from tools import garmin_routes


START = datetime(2026, 5, 1, 8, tzinfo=timezone.utc)
GPX = b"""<gpx xmlns="http://www.topografix.com/GPX/1/1">
<trk><name>Private note</name><trkseg>
<trkpt lat="55" lon="11"><ele>5.1</ele><time>2026-05-01T08:00:00Z</time></trkpt>
<trkpt lat="55.0001" lon="11"><ele>6</ele><time>2026-05-01T08:00:03Z</time></trkpt>
</trkseg><trkseg>
<trkpt lat="55.0003" lon="11"><ele>8</ele><time>2026-05-01T10:00:20+02:00</time></trkpt>
<trkpt lat="55.0004" lon="11"><ele>9</ele><time>2026-05-01T08:00:30Z</time></trkpt>
</trkseg></trk></gpx>"""


def archive(**files):
    data = io.BytesIO()
    with ZipFile(data, "w") as zipped:
        for name, content in files.items():
            zipped.writestr(name, content)
    return data.getvalue()


def fit_file(count=3):
    encoder = Encoder()
    encoder.write_mesg(dict(mesg_num=0, type="activity", time_created=START, serial_number=123456))
    for i in range(count):
        encoder.write_mesg(dict(mesg_num=20, timestamp=START + timedelta(seconds=10 * i),
                                position_lat=round((55 + i / 10000) * 2**31 / 180),
                                position_long=round(11 * 2**31 / 180), heart_rate=150,
                                distance=20 * i, enhanced_altitude=5 + i))
    return encoder.close()


def detail():
    return {"summaryDTO": {"startTimeGMT": "2026-05-01T08:00:00.000", "elapsedDuration": 30},
            "metadataDTO": {"trimmed": False}, "timeZoneUnitDTO": {"timeZone": "Europe/Copenhagen"}}


class GarminRouteTests(unittest.TestCase):
    def test_gpx_original_keeps_elapsed_time_across_segments_without_inventing_distance(self):
        track, profile = garmin_routes.decode(archive(**{"race.GPX": GPX}), detail())
        self.assertEqual(track, {"start": START.isoformat(), "zone": "Europe/Copenhagen", "breaks": [2],
                                 "points": [[55, 11, None, 5, 0], [55.0001, 11, None, 6, 3],
                                            [55.0003, 11, None, 8, 20], [55.0004, 11, None, 9, 30]]})
        self.assertEqual(profile, [])

    def test_gpx_rejects_ambiguous_tracks_bad_coordinates_and_unaligned_times(self):
        for data in (GPX.replace(b"</trk>", b"</trk><trk/>"), GPX.replace(b'lat="55"', b'lat="nan"'),
                     GPX.replace(b"08:00:30Z", b"08:00:31Z"), GPX.replace(b"08:00:30Z", b"08:00:30"),
                     GPX.replace(b"08:00:30Z", b"08:00:01Z"), GPX[:-10]):
            with self.assertRaises(ValueError):
                garmin_routes.decode(archive(**{"race.gpx": data}), detail())

    def test_route_download_uses_garmin_id_but_both_files_use_site_id(self):
        session = Mock()
        result = session.request.return_value
        result.status_code = 200
        result.iter_content.return_value = [archive(**{"run.fit": fit_file()})]
        race = dict(id="456", sport="trail_run", elevation=2, start=None)
        with TemporaryDirectory() as tmp:
            root = Path(tmp)
            importer.race_route(session, {}, "123", race, detail(), {"track": True}, root)
            self.assertEqual(session.request.call_args.args, ("GET", importer.GARMIN + "/download-service/files/activity/123"))
            self.assertFalse(session.request.call_args.kwargs["allow_redirects"])
            self.assertEqual(json.loads((root / "_data/routes/456.json").read_text()), {"track": True, "elevation": 2})
            track = json.loads((root / "assets/race-tracks/456.json").read_text())
            self.assertEqual(race["start"], track["points"][0][:2])
            self.assertEqual(len(track["points"]), 3)

    def test_approved_manual_fit_upload_is_a_recording_but_a_manual_entry_is_not(self):
        session = Mock()
        response = session.request.return_value
        response.status_code = 200
        response.iter_content.return_value = [archive(**{"uploaded.fit": fit_file()})]
        activity = detail()
        meta = activity["metadataDTO"]
        activity["accessControlRuleDTO"] = {"typeKey": "public"}
        activity["summaryDTO"].update(startLatitude=55, startLongitude=11, endLatitude=55.0002, endLongitude=11)
        meta.update(manualActivity=True, fileFormat={"formatKey": "fit"})
        race = dict(id="456", sport="run", elevation=2, start=None)
        with TemporaryDirectory() as tmp:
            root = Path(tmp)
            importer.race_route(session, {}, "123", race, activity, {"track": False}, root)
            importer.race_route(session, {}, "123", race, activity, {"track": True}, root, has_polyline=False)
            activity["accessControlRuleDTO"]["typeKey"] = "private"
            importer.race_route(session, {}, "123", race, activity, {"track": True}, root)
            activity["accessControlRuleDTO"]["typeKey"] = "public"
            activity["summaryDTO"]["startLatitude"] = None
            importer.race_route(session, {}, "123", race, activity, {"track": True}, root)
            activity["summaryDTO"]["startLatitude"] = 55
            meta["trimmed"] = True
            importer.race_route(session, {}, "123", race, activity, {"track": True}, root)
            meta.update(trimmed=False, fileFormat=None)
            importer.race_route(session, {}, "123", race, activity, {"track": True}, root)
            session.request.assert_not_called()
            meta["fileFormat"] = {"formatKey": "fit"}
            with self.assertRaises(ValueError):
                garmin_routes.decode(archive(**{"run.gpx": GPX}), activity)
            importer.race_route(session, {}, "123", race, activity, {"track": True}, root)
            session.request.assert_called_once()
            track = json.loads((root / "assets/race-tracks/456.json").read_text())
            self.assertEqual(len(track["points"]), 3)

    def test_real_fit_preserves_alignment_and_does_not_export_private_fields(self):
        track, profile = garmin_routes.decode(archive(**{"activity.fit": fit_file()}), detail())
        self.assertEqual(track, {"start": START.isoformat(), "zone": "Europe/Copenhagen", "points": [
            [55, 11, 0, 5, 0], [55.0001, 11, 20, 6, 10], [55.0002, 11, 40, 7, 20]]})
        self.assertEqual(profile, [])

    def test_sampling_keeps_original_endpoints_and_corresponding_elevation(self):
        with patch.object(garmin_routes, "TRACK_POINTS", 2):
            track, _ = garmin_routes.decode(archive(**{"run.FIT": fit_file()}), detail())
        self.assertEqual(track["points"], [[55, 11, 0, 5, 0], [55.0002, 11, 40, 7, 20]])

    def test_sampling_does_not_draw_through_a_recording_gap(self):
        records = [(55 + i / 1000, 10, i * 5, 12, START + timedelta(seconds=i)) for i in range(8)]
        records[3] = (None, None, 15, 12, START + timedelta(seconds=3))
        with patch.object(garmin_routes, "fit_records", return_value=records), patch.object(garmin_routes, "TRACK_POINTS", 4):
            track, _ = garmin_routes.decode(archive(**{"run.fit": b"synthetic"}), detail())
        self.assertEqual([p[4] for p in track["points"]], [0, 2, 4, 7])
        self.assertEqual(track["breaks"], [2])

    def test_short_segments_are_not_lost_when_sampling_a_long_recording(self):
        records = [(55, 10, None, 12, START + timedelta(seconds=i)) for i in range(30)]
        for i in (2, 4):
            records[i] = (None, None, None, None, None)
        with patch.object(garmin_routes, "fit_records", return_value=records), patch.object(garmin_routes, "TRACK_POINTS", 6):
            track, _ = garmin_routes.decode(archive(**{"run.fit": b"synthetic"}), detail())
        self.assertEqual([p[4] for p in track["points"]], [0, 1, 3, 5, 17, 29])
        self.assertEqual(track["breaks"], [2, 3])

    def test_unsupported_original_omits_only_route_but_network_errors_abort(self):
        session = Mock()
        result = session.request.return_value
        result.status_code = 200
        result.iter_content.return_value = [b"private payload"]
        race = dict(id="456", sport="run", elevation=2, start=None)
        with TemporaryDirectory() as tmp, redirect_stderr(io.StringIO()) as log:
            root = Path(tmp)
            importer.race_route(session, {}, "123", race, detail(), {"track": True}, root)
            self.assertEqual(json.loads((root / "_data/routes/456.json").read_text()), {"track": False, "elevation": 2})
            self.assertFalse((root / "assets/race-tracks/456.json").exists())
            self.assertIsNone(race["start"])
            self.assertIn("Race route unavailable", log.getvalue())
            self.assertNotIn("private", log.getvalue())
            result.status_code = 503
            with self.assertRaises(importer.ImportFailure):
                importer.race_route(session, {}, "123", race, detail(), {"track": True}, root)

    def test_no_route_from_mismatched_corrupt_or_ambiguous_original(self):
        bad_start = detail()
        bad_start["summaryDTO"]["startTimeGMT"] = "2026-05-02T08:00:00.000"
        fit = fit_file()
        for data, activity in [(archive(**{"a.fit": fit}), bad_start),
                               (archive(**{"a.fit": fit[:-1]}), detail()),
                               (archive(**{"a.fit": fit, "b.fit": fit}), detail()),
                               (b"not a ZIP", detail())]:
            with self.assertRaises(ValueError):
                garmin_routes.decode(data, activity)

    def test_does_not_download_unapproved_nonrunning_or_trimmed_routes(self):
        session = Mock()
        with TemporaryDirectory() as tmp:
            for sport, allowed, trimmed in [("run", False, False), ("ride", True, False), ("run", True, True)]:
                activity = detail()
                activity["metadataDTO"]["trimmed"] = trimmed
                race = dict(id="456", sport=sport, elevation=2, start=None)
                importer.race_route(session, {}, "123", race, activity, {"track": allowed}, Path(tmp))
                self.assertIsNone(race["start"])
                self.assertFalse(json.loads((Path(tmp) / "_data/routes/456.json").read_text())["track"])
            session.request.assert_not_called()
