import io
import json
import os
import sys
import unittest
from contextlib import redirect_stderr
from datetime import date
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import Mock, patch

from tools import fetch_garmin_activities as importer
from tools import sync_garmin


TODAY = date(2026, 12, 19)


def response(value, status=200):
    return Mock(status_code=status, text="temporary-token", **{"json.return_value": value})


def activity(key, sport="strength_training", event="training", day="2026-12-01"):
    item = {"activityId": key, "ownerId": 45, "privacy": {"typeKey": "public"},
            "startTimeLocal": day + " 00:02:45", "activityType": {"typeKey": sport},
            "eventType": {"typeKey": event}, "ownerFullName": "private owner"}
    detail = {"activityId": key, "userProfileId": 45, "activityName": "Morning session",
              "activityTypeDTO": item["activityType"], "eventTypeDTO": item["eventType"],
              "accessControlRuleDTO": {"typeKey": "public"}, "description": "private notes",
              "metadataDTO": {"activityImages": [{"url": "https://example.com/signed"}]},
              "summaryDTO": {"startTimeLocal": day + "T00:02:45.100", "duration": 600,
                             "elapsedDuration": 650, "distance": 1300.1, "elevationGain": 16.9,
                             "startLatitude": 55.1, "averageHR": 144}}
    return item, detail


def link(garmin=123, site="456", **fields):
    return dict(garmin_id=str(garmin), site_id=site, approved=True, **fields)


def config(*links):
    return {"owner_id": "45", "activities": list(links)}


class GarminTests(unittest.TestCase):
    def setUp(self):
        self.session = Mock()

    def fetch(self, *responses, links=None):
        self.session.request.side_effect = [response(None), *responses]
        with patch.dict(os.environ, {"GARMIN_PERSONAL_API_KEY": "key"}, clear=True):
            return importer.fetch(self.session, links or config(link()), TODAY)

    def test_ssm_uses_only_requested_parameters_and_never_falls_back_to_local_keys(self):
        client = Mock()
        client.get_parameter.return_value = {"Parameter": {"Value": "g"}}
        with patch.dict(os.environ, {"AWS_SSM_APP_PATH": "/example/"}, clear=True):
            self.assertEqual(importer.ssm_key(client), "g")
            client.get_parameter.assert_called_once_with(Name="/example/GARMIN_API_KEY", WithDecryption=True)
            del os.environ["AWS_SSM_APP_PATH"]
            with self.assertRaises(importer.ImportFailure):
                importer.ssm_key(client)

    def test_only_garmin_supplies_workouts_and_copied_sets(self):
        item, detail = activity(123)
        other, _ = activity(124)
        detail["description"] = "Logged with hevyapp.com\nRow\nSet 1: 30 s [Warm-up]\nSet 2: 500 m in 120 s"
        pages = [response([item]), response([other]), response([])]
        rows, races = self.fetch(*pages, response(detail), *pages,
                                 links=config(link(description=True), {"approved": False}))
        self.assertEqual(races, [])
        self.assertEqual([r["id"] for r in rows], ["456"])
        self.assertEqual(rows[0]["description"], detail["description"])
        self.assertIn("strength_digest", rows[0])
        for private in ("workout-id", "private", "signed", "averageHR", "startLatitude", "temporary-token"):
            self.assertNotIn(private, json.dumps(rows))
        calls = self.session.request.call_args_list
        self.assertEqual([c.kwargs["params"]["start"] for c in calls if c.kwargs["params"]], [0, 1, 2] * 2)
        self.assertEqual(calls[0].kwargs["headers"], {"Authorization": "ApiKey key"})
        self.assertEqual(calls[1].kwargs["headers"]["Authorization"], "Bearer temporary-token")
        self.assertTrue(all(not c.kwargs["allow_redirects"] for c in calls))
        self.assertTrue(all(c.args[1].startswith(importer.GARMIN + "/") for c in calls))
        hidden, _ = self.fetch(*pages, response(detail), *pages)
        self.assertNotIn("description", hidden[0])
        self.assertNotIn("strength_digest", hidden[0])

    def test_foreign_and_child_activities_do_not_trigger_detail_reads(self):
        item, _ = activity(123)
        for change in ({"ownerId": 77}, {"parentId": 1}):
            page = response([dict(item, **change)])
            self.assertEqual(self.fetch(page, response([]), page, response([])), ([], []))

    def test_full_import_includes_every_owner_audience_but_never_other_people_or_child_laps(self):
        items, details = [], []
        for key, audience in enumerate(["groups", "private", "public"], 123):
            item, detail = activity(key)
            item["privacy"] = detail["accessControlRuleDTO"] = {"typeKey": audience}
            detail["description"] = "Morning\nLogged with hevyapp.com\nPress\nSet 1: 12 kg x 5"
            items.append(item)
            details.append(response(detail))
        items.extend([dict(items[0], activityId=126, ownerId=99), dict(items[0], activityId=127, parentId=123)])
        pages = [response(items), response([])]
        rows, _ = self.fetch(*pages, *details, *pages, links=dict(config(link()), all_owner_activities=True))
        self.assertEqual([r["id"] for r in rows], ["456", "124", "125"])
        self.assertTrue(all(r["public"] and r["strength_digest"] and r["name"] == "Morning session" for r in rows))
        self.assertTrue(all(r["description"].startswith("Morning") for r in rows))
        self.assertNotIn("privacy", json.dumps(rows))
        self.assertNotIn("signed", json.dumps(rows))
        self.assertNotIn("startLatitude", json.dumps(rows))

    def test_new_garmin_activity_cannot_take_an_existing_site_id(self):
        items = [activity(123)[0], activity(456)[0]]
        with self.assertRaisesRegex(importer.ImportFailure, "conflicting"):
            self.fetch(response(items), response([]), links=dict(config(link()), all_owner_activities=True))

    def test_scheduled_refresh_preserves_only_identity_and_gallery_and_discovers_new_sessions(self):
        with TemporaryDirectory() as tmp:
            root = Path(tmp)
            site = root / "site"
            url = importer.IMAGES + "activities/456/" + "f" * 32 + ".webp"
            previous = dict(id="456", source="garmin", public=True, date="2020-01-01", name="Previous",
                            url="https://connect.garmin.com/modern/activity/123", photos=[dict(url=url, thumb=url)])
            importer.write_training(site, [previous], [], TODAY)
            old, _ = activity(123, day="2020-01-01")
            old.update(activityName="Corrected", duration=100, elapsedDuration=120, privacy={"typeKey": "private"})
            new, _ = activity(789)
            new.update(activityName="Evening", duration=60, elapsedDuration=75, description="Logged with hevyapp.com\nPress\nSet 1: 10 kg x 5")
            other = dict(new, activityId=999, ownerId=46)
            pages = [response([other, new, old]), response([])]
            with patch.object(importer, "authenticate", return_value={}), patch.object(importer.requests, "Session") as client:
                client.return_value.__enter__.return_value = self.session
                self.session.request.side_effect = [*pages, *pages]
                sync_garmin.sync(root, TODAY)
                archive = site / "training/history/2020-01.json"
                recent = site / "_data/training.json"
                [corrected] = json.loads(archive.read_text())
                self.assertEqual((corrected["id"], corrected["name"], corrected["photos"]),
                                 ("456", "Corrected", previous["photos"]))
                [added] = json.loads(recent.read_text())
                self.assertEqual(added["id"], "789")
                self.assertIn("strength_digest", added)
                before = [p.read_bytes() for p in (archive, recent)]
                self.session.request.side_effect = [response([dict(new, ownerId=46), old]), response([])]
                with self.assertRaisesRegex(importer.ImportFailure, "owner"):
                    sync_garmin.sync(root, TODAY)
                self.session.request.side_effect = [response([new]), response([]), *pages]
                with self.assertRaisesRegex(importer.ImportFailure, "changed"):
                    sync_garmin.sync(root, TODAY)
                self.assertEqual([p.read_bytes() for p in (archive, recent)], before)
                updated = dict(new, activityName="Updated")
                self.session.request.side_effect = [response([updated]), response([])] * 2
                sync_garmin.sync(root, TODAY)
                self.assertEqual(json.loads(recent.read_text())[0]["name"], "Updated")
                self.assertEqual(json.loads(archive.read_text()), [corrected])
                self.session.request.side_effect = [*pages, *pages]
                sync_garmin.sync(root, TODAY)
                for expected in (True, False):
                    self.session.request.side_effect = [response([new]), response([])] * 2
                    sync_garmin.sync(root, TODAY)
                    self.assertEqual(archive.exists(), expected)
                    history = json.loads((site / "_data/training_history.json").read_text())
                    self.assertEqual("456" in history["by_id"], expected)

    def test_trail_replacement_discovers_one_new_id_and_preserves_old_links_across_refreshes(self):
        day = "2023-03-16"
        old_ids = {"8724612498", "8724612603", "10707230361", "10707230287", "10707230289"}

        def run(key, sport, name, distance, start):
            item, _ = activity(key, sport, day=day)
            return dict(item, activityName=name, distance=distance, startTimeGMT=f"{day} {start}",
                        startTimeLocal=f"{day} {int(start[:2]) + 1}{start[2:]}",
                        duration=3723.8209075927734, elapsedDuration=3723.8209075927734)

        old = run(10707230361, "multi_sport", "Billund Multisport", 9858.020202636719, "14:34:16")
        cooldown = run(10707231383, "trail_running", "Cool down", 4061, "15:36:00")
        new = dict(run(99123456789, "trail_running", "Hill repeats", 9858.020202636719, "14:34:16"),
                   description="Session notes\n#workout")
        duplicate = dict(new, activityId=99123456790)
        with TemporaryDirectory() as tmp, patch.object(importer, "authenticate", return_value={}), \
                patch.object(importer.requests, "Session") as client, \
                patch.object(sync_garmin.garmin_media, "refresh", side_effect=FileNotFoundError):
            client.return_value.__enter__.return_value = self.session
            root, site = Path(tmp), Path(tmp) / "site"
            original = importer.compact(old, None, link(10707230361, "10707230361", description=True), {})
            separate = importer.compact(cooldown, None, link(10707231383, "8724612601", description=True), {})
            importer.write_training(site, [separate, original], [], TODAY)
            archive = site / "training/history/2023-03.json"
            history = site / "_data/training_history.json"

            def refresh(*items, day_rows=None, failure=None):
                def read(method, url, **kwargs):
                    params = kwargs["params"]
                    if params["excludeChildren"] == "true":
                        return response([] if params["start"] else [*items, cooldown])
                    self.assertEqual((params["startDate"], params["endDate"]), (day, day))
                    if failure:
                        return response([], failure)
                    rows = day_rows if day_rows is not None else [*items, cooldown]
                    return response(rows[params["start"]:params["start"] + 1])
                self.session.request.side_effect = read
                sync_garmin.sync(root, TODAY)

            def reject(*items, **kwargs):
                before = (archive.read_bytes(), history.read_bytes())
                with self.assertRaises(importer.ImportFailure):
                    refresh(*items, **kwargs)
                self.assertEqual((archive.read_bytes(), history.read_bytes()), before)

            refresh(old)
            self.assertEqual(json.loads(archive.read_text()), [separate, original])
            self.assertNotIn("activity_aliases", json.loads(history.read_text()))
            reject(old, new)
            reject()
            reject(new, duplicate)
            for change in [dict(description=""), dict(description="#workout #longrun"), dict(distance=9858.01),
                           dict(elapsedDuration=3723.822), dict(duration=3723.820), dict(activityName="Another run"),
                           dict(startTimeGMT=day + " 14:34:17"), dict(parentId=42), dict(ownerId=99),
                           dict(activityType={"typeKey": "running"})]:
                with self.subTest(change=change):
                    reject(dict(new, **change))
            for key in [10707230361, 10707230287, 10707230289]:
                reject(new, day_rows=[new, cooldown, dict(old, activityId=key, parentId=10707230361)])
            reject(new, day_rows=[new])
            reject(new, day_rows=[cooldown])
            reject(new, day_rows=[new, cooldown, duplicate])
            reject(new, failure=503)
            for _ in range(2):
                refresh(new)
                rows = json.loads(archive.read_text())
                self.assertEqual(rows[0], separate)
                self.assertEqual([(r["id"], r["run_type"]) for r in rows],
                                 [("8724612601", "easy"), ("99123456789", "workout")])
                self.assertEqual(sum(r["distance"] for r in rows), 13919)
                index = json.loads(history.read_text())
                self.assertEqual(index["activity_aliases"], dict.fromkeys(old_ids, "99123456789"))
                self.assertEqual(set(index["by_id"]), {"8724612601", "99123456789"})
                self.assertNotIn("pending_removals", index)
            reject(duplicate)
            reject(new, duplicate)
            reject(old, new)
            refresh(dict(new, activityName="Updated title"))
            self.assertEqual(json.loads(history.read_text())["activity_aliases"], dict.fromkeys(old_ids, "99123456789"))

    def test_scheduled_refresh_retries_one_discarded_snapshot_but_not_other_errors(self):
        changed = importer.ListingChanged("Listing changed")
        for attempts, expected in [([changed, None], 0), ([changed, changed], 1),
                                   ([importer.ImportFailure("Invalid owner")], 1)]:
            with patch.object(sync_garmin, "sync", side_effect=attempts) as sync, redirect_stderr(io.StringIO()):
                self.assertEqual(sync_garmin.main(), expected)
                self.assertEqual(sync.call_count, len(attempts))

    def test_scheduled_refresh_rejects_an_unmigrated_site_before_reading_credentials(self):
        with TemporaryDirectory() as tmp, patch.object(importer, "authenticate") as auth:
            root = Path(tmp)
            previous = dict(id="456", source="other", public=True, date=TODAY.isoformat(),
                            url="https://example.org/activities/456")
            importer.write_training(root / "site", [previous], [], TODAY)
            with self.assertRaisesRegex(importer.ImportFailure, "Garmin-only"):
                sync_garmin.sync(root, TODAY)
            auth.assert_not_called()

    def test_paired_output_rollback(self):
        with TemporaryDirectory() as work:
            root = Path(work)
            for name in ("fresh", "collection", "media"):
                (root / name).write_text(name)
            with self.assertRaises(FileNotFoundError):
                sync_garmin.replace_paths([(root / "fresh", root / "collection"), (root / "missing", root / "media")], root)
            self.assertEqual((root / "collection").read_text(), "collection")
            self.assertEqual((root / "media").read_text(), "media")

    def test_refresh_rejects_inconsistent_galleries(self):
        with TemporaryDirectory() as tmp, patch.object(importer, "fetch") as fetch:
            root = Path(tmp)
            site = root / "site"
            url = importer.IMAGES + "activities/456/" + "e" * 32 + ".webp"
            row = dict(id="456", source="garmin", public=True, date=TODAY.isoformat(),
                       url="https://connect.garmin.com/modern/activity/123", photos=[dict(url=url, thumb=url)])
            race = dict(row, start=None)
            importer.write_training(site, [row], [race], TODAY)
            for rows, races in [([dict(row, photos=[])], [race]), ([row], [dict(race, photos=[])])]:
                fetch.return_value = rows, races
                with self.assertRaisesRegex(importer.ImportFailure, "gallery"):
                    sync_garmin.sync(root, TODAY)
                self.assertEqual(json.loads((site / "_data/races.json").read_text()), [race])
                self.assertEqual(json.loads((site / "_data/training.json").read_text()), [row])

    def test_missing_race_and_route_do_not_block_unrelated_updates(self):
        for change in ("deleted", "training", "no_gps", "unknown_event", "download_error", "corrupt"):
            with self.subTest(change=change), TemporaryDirectory() as tmp, \
                    patch.object(importer, "authenticate", return_value={}), \
                    patch.object(importer.requests, "Session") as client, redirect_stderr(io.StringIO()):
                client.return_value.__enter__.return_value = self.session
                root = Path(tmp)
                site = root / "site"
                item, detail = activity(123, "running", "race")
                row = importer.compact(item, detail, link(), {})
                other, _ = activity(789)
                other.update(activityName="Previous", elapsedDuration=75)
                previous = importer.compact(other, None, link(789, "789"), {})
                race = dict(row, start=[55, 11], photos=[])
                importer.write_training(site, [row, previous], [race], TODAY)
                track = site / "assets/race-tracks/456.json"
                route = site / "_data/routes/456.json"
                for path, data in ((track, {"points": [[55, 11], [55, 12]]}), (route, {"track": True})):
                    path.parent.mkdir(parents=True)
                    path.write_text(json.dumps(data))
                item.update(activityName="Morning session", elapsedDuration=650, hasPolyline=False)
                details = [response(detail)]
                if change in ("training", "unknown_event", "deleted"):
                    item["eventType"] = {"typeKey": "training"} if change == "training" else None
                    details = []
                if change in ("download_error", "corrupt"):
                    item["hasPolyline"] = True
                    detail["metadataDTO"]["trimmed"] = False
                    download = response(None, 503 if change == "download_error" else 200)
                    download.iter_content.return_value = [b"incomplete"]
                    details.append(download)
                for run in (1, 2):
                    other["activityName"] = f"Update {run}"
                    items = [other] if change == "deleted" else [other, item]
                    pages = [response(items), response([])]
                    self.session.request.side_effect = [*pages, *details, *pages]
                    sync_garmin.sync(root, TODAY)
                    rows = {r["id"]: r for r in json.loads((site / "_data/training.json").read_text())}
                    races = json.loads((site / "_data/races.json").read_text())
                    self.assertEqual(rows["789"]["name"], f"Update {run}")
                    self.assertEqual("456" in rows, change != "deleted" or run == 1)
                    self.assertEqual(bool(races), change != "training" and "456" in rows)
                    if change == "training":
                        self.assertEqual(rows["456"]["run_type"], "easy")
                    visible = bool(races) and not (change == "no_gps" and run == 2)
                    self.assertEqual(track.exists(), visible)
                    self.assertEqual(route.exists(), bool(races))
                    if races:
                        self.assertEqual(races[0]["start"], [55, 11] if visible else None)
                        self.assertEqual(json.loads(route.read_text())["track"], visible)

    def test_transportation_is_a_commute_without_replacing_the_sport(self):
        for kind, event, sport, commute in [
            ("cycling", "transportation", "ride", True),
            ("cycling", "commuting", "ride", True),
            ("cycling", "uncategorized", "ride", False),
            ("running", "transportation", "run", True),
            ("street_running", "uncategorized", "run", False),
        ]:
            with self.subTest(kind=kind, event=event):
                item, detail = activity(123, kind, event)
                pages = [response([item]), response([])]
                rows, _ = self.fetch(*pages, response(detail), *pages)
                self.assertEqual(rows[0]["sport"], sport)
                self.assertEqual(rows[0].get("commute", False), commute)
                self.assertEqual(rows[0]["non_training"], commute or sport == "ride")

    def test_run_tags_only_classify_approved_run_descriptions(self):
        for sport, event, text, expected in [
            ("running", "training", "Tempo session\n\n#LongRun", "long"),
            ("trail_running", "uncategorized", "#workout today #WORKOUT", "workout"),
            ("running", "race", "#workout", "race"),
            ("cycling", "training", "#longrun", None),
            ("running", "uncategorized", "#longrunner #workouts notes#workout", "easy"),
            ("running", "training", "#longrun #workout", "easy"),
        ]:
            with self.subTest(sport=sport, event=event, text=text):
                item, detail = activity(123, sport, event)
                detail["description"] = text
                pages = [response([item]), response([])]
                rows, _ = self.fetch(*pages, response(detail), *pages, links=config(link(description=True)))
                self.assertEqual(rows[0].get("run_type"), expected)
                self.assertEqual(rows[0]["description"], text)

    def test_free_tags_are_distinct_from_run_types_and_not_taken_from_links_or_rankings(self):
        for sport, event, expected in [("running", "training", "long"), ("running", "race", "race"),
                                       ("cycling", "transportation", None)]:
            with self.subTest(sport=sport):
                item, detail = activity(123, sport, event)
                detail["description"] = ("#LongRun #Mors2027, #mors2027\n#LØB #night-run #zone_2 "
                                         "#workout-plan #123 # 4 https://example.org/#section abc#def")
                pages = [response([item]), response([])]
                rows, races = self.fetch(*pages, response(detail), *pages, links=config(link(description=True)))
                self.assertEqual(rows[0].get("run_type"), expected)
                self.assertEqual(rows[0]["tags"], ["mors2027", "løb", "night-run", "zone_2", "workout-plan"])
                if races:
                    self.assertNotIn("tags", races[0])

    def test_unapproved_description_does_not_reveal_a_run_tag(self):
        item, detail = activity(123, "running")
        detail["description"] = "#workout #private"
        pages = [response([item]), response([])]
        rows, _ = self.fetch(*pages, response(detail), *pages)
        self.assertEqual(rows[0]["run_type"], "easy")
        self.assertNotIn("description", rows[0])
        self.assertNotIn("tags", rows[0])

    def test_description_tags_override_title_and_distance_in_recent_and_archived_highlights(self):
        with TemporaryDirectory() as work:
            root = Path(work)
            mapping, out = root / "mapping", root / "snapshot"
            mapping.write_text(json.dumps(config(link(description=True), link(124, "457", description=True))))
            recent, _ = activity(123, "running", day=date.today().isoformat())
            recent.update(activityName="6K Tempo", elapsedDuration=600, distance=6000, description="#longrun #mors")
            archived, _ = activity(124, "trail_running", day="2020-04-04")
            archived.update(activityName="Morning Run", elapsedDuration=7200, distance=22000, description="#workout #mors")
            pages = [response([recent, archived]), response([])]
            self.session.request.side_effect = [response(None), *pages, *pages]
            with patch.object(sys, "argv", ["fetch", str(mapping), str(out)]), \
                    patch.object(importer.requests, "Session") as client, \
                    patch.dict(os.environ, GARMIN_PERSONAL_API_KEY="key"):
                client.return_value.__enter__.return_value = self.session
                self.assertEqual(importer.main(), 0)
            highlights = json.loads((out / "_data/run_highlights.json").read_text())
            self.assertEqual(highlights["long"]["distance"]["id"], "456")
            self.assertEqual(highlights["workout"]["distance"]["id"], "457")
            for path in ["_data/training.json", "training/history/2020-04.json"]:
                self.assertEqual(json.loads((out / path).read_text())[0]["tags"], ["mors"])

    def test_only_garmin_classifies_the_activity_even_if_the_mapping_has_old_tags(self):
        item, detail = activity(123, "running", "uncategorized")
        pages = [response([item]), response([])]
        rows, races = self.fetch(*pages, response(detail), *pages,
                                 links=config(link(sport="hyrox", run_type="race", commute=True)))
        self.assertEqual(races, [])
        self.assertEqual(rows[0]["sport"], "run")
        self.assertEqual(rows[0]["run_type"], "easy")
        self.assertNotIn("commute", rows[0])
        self.assertEqual(rows[0]["source"], "garmin")
        self.assertTrue(all(call.args[1].startswith(importer.GARMIN + "/")
                            for call in self.session.request.call_args_list))

    def test_complete_public_listing_avoids_a_detail_call_and_detects_edits_during_sync(self):
        item, detail = activity(123)
        item.update(activityName="Workout", duration=600, elapsedDuration=650, movingDuration=540,
                    description="Logged with hevyapp.com\nPress\nSet 1: 50 kg x 5")
        pages = [response([item]), response([])]
        links = config(link(description=True))
        rows, _ = self.fetch(*pages, *pages, links=links)
        self.assertEqual(self.session.request.call_count, 5)
        self.assertEqual((rows[0]["elapsed"], rows[0]["moving"]), (650, 540))
        self.assertEqual(rows[0]["description"], item["description"])
        self.assertNotIn("private owner", json.dumps(rows))
        with self.assertRaises(importer.ListingChanged):
            self.fetch(*pages, response([dict(item, description="Revised")]), response([]), links=links)

    def test_missing_elapsed_requires_detail_and_never_uses_timer_or_moving_time(self):
        item, detail = activity(123)
        item.update(activityName="Workout", duration=600, movingDuration=540)
        pages = [response([item]), response([])]
        rows, _ = self.fetch(*pages, response(detail), *pages)
        self.assertEqual((rows[0]["elapsed"], rows[0]["moving"]), (650, 540))
        del detail["summaryDTO"]["elapsedDuration"]
        with self.assertRaisesRegex(importer.ImportFailure, "elapsed"):
            self.fetch(*pages, response(detail), *pages)

    def test_inconsistent_or_incomplete_responses_stop_the_import(self):
        item, detail = activity(123)
        page = response([item])
        for batch in ([page, page], [response([])], [page, response(None, 429)],
                      [page, response([]), response(dict(detail, activityId=12))],
                      [page, response([]), response(dict(detail, userProfileId=77))],
                      [page, response([]), response(detail), response([dict(item, ownerId=77)]), response([])]):
            with self.assertRaises(importer.ImportFailure):
                self.fetch(*batch)

    def test_invalid_mappings_fail_before_authentication(self):
        for links in ([link(), link(124)], [link(), link(site="99")], [link(site=str(2**53))],
                      [link(hevy_id="obsolete-direct-lookup")]):
            with self.assertRaises(importer.ImportFailure):
                self.fetch(links=config(*links))
        self.session.request.assert_not_called()

    def test_cli_builds_a_private_snapshot_with_ordered_verified_photos_and_structured_totals(self):
        with TemporaryDirectory() as work:
            root = Path(work)
            mapping, gallery, out = root / "mapping", root / "photos", root / "snapshot"
            mapping.write_text(json.dumps(config(link(), link(124, "457", description=True))))
            def photo(position, status="verified", duplicate=None):
                return json.dumps(dict(site_id="456", position=position, status=status, duplicate_of=duplicate,
                                       path=f"activities/456/{position:032x}.webp", deployment_id="release",
                                       version=f"{position:032x}" + "a" * 32, webp_sha256="b" * 64, bytes=321,
                                       verified_at="2026-12-01T01:00:00Z"))
            gallery.write_text("\n".join([photo(12), photo(1), photo(3, "missing"), photo(5, "prepared"),
                                          photo(6, duplicate=1)]))
            race, race_detail = activity(123, "trail_running", "race", "2020-04-04")
            gym, gym_detail = activity(124, day=date.today().isoformat())
            pages = [response([gym, race]), response([])]
            gym_detail["description"] = "Logged with hevyapp.com\nPress\nSet 1: 40 kg x 5\nRow\nSet 1: 500 m in 120 s"
            self.session.request.side_effect = [response(None), *pages, response(race_detail),
                                                response(gym_detail), *pages]
            args = ["fetch", str(mapping), str(out), "--photos", str(gallery)]
            with patch.object(sys, "argv", args), patch.object(importer.requests, "Session") as client, \
                    patch.dict(os.environ, GARMIN_PERSONAL_API_KEY="key"):
                client.return_value.__enter__.return_value = self.session
                self.assertEqual(importer.main(), 0)
                args[2] = str(root / "failed")
                self.session.request.side_effect = [response(None), response({"message": "private data"}, 403)]
                error = io.StringIO()
                with redirect_stderr(error):
                    self.assertEqual(importer.main(), 1)
                self.assertIn("403", error.getvalue())
                self.assertNotIn("private data", error.getvalue())
                self.assertFalse((root / "failed").exists())
            recent = json.loads((out / "_data/training.json").read_text())[0]
            self.assertEqual((recent["id"], recent["url"]), ("457", "https://connect.garmin.com/modern/activity/124"))
            month = recent["date"][:7]
            details = json.loads((out / f"training/strength/{month}.json").read_text())
            self.assertEqual(recent["strength_digest"], details["457"]["digest"])
            self.assertEqual(details["457"]["workout"]["exercises"][1]["sets"],
                             [dict(number=1, distance=500, distanceUnit="m", seconds=120)])
            self.assertEqual(json.loads((out / "_data/training_history.json").read_text())["by_id"], {"456": "2020-04"})
            archived = json.loads((out / "training/history/2020-04.json").read_text())[0]
            self.assertEqual((archived["sport"], archived["time"], archived["run_type"]), ("trail_run", "00:02", "race"))
            self.assertEqual((archived["distance"], archived["elevation"], archived["moving"], archived["elapsed"]),
                             (1300, 17, None, 650))
            race = json.loads((out / "_data/races.json").read_text())[0]
            self.assertEqual(race["url"], "https://connect.garmin.com/modern/activity/123")
            self.assertEqual(archived["url"], race["url"])
            highlights = json.loads((out / "_data/run_highlights.json").read_text())
            self.assertEqual(highlights["race"]["distance"], {"value": 1300, "date": "2020-04-04", "id": "456"})
            self.assertEqual(highlights[""]["elapsed"]["value"], 650)
            self.assertIsNone(race["start"])
            self.assertEqual([p["url"] for p in race["photos"]],
                             [importer.IMAGES + f"activities/456/{n:032x}.webp" for n in (1, 12)])
            records = json.loads((out / "training/strength/records.json").read_text())
            self.assertEqual(records["Press"]["volume"]["kg"], 200)
