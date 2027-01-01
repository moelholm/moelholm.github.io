# Garmin activity import

`fetch_garmin_activities.py` reads activities only from the [Garmin Connect Personal API](https://developer.garmin.com/gc-developer-program/personal/swagger-docs/).
It writes a private snapshot, never to Garmin or Hevy. The scheduled refresh in `sync_garmin.py`
requires an existing, reviewed Garmin-only site cache. It cannot perform the initial migration.

Use Python 3.10+ with the dependencies in `tools/requirements.txt` and Node.js for the site's run records. Keep the mapping, optional verified Cloudflare JSONL and output
outside the checkout. Example mapping with synthetic IDs:

```json
{
  "owner_id": "42",
  "activities": [
    {"garmin_id": "101", "site_id": "501", "approved": true, "description": true},
    {"garmin_id": "102", "site_id": "502", "approved": true}
  ]
}
```

`owner_id` is the Garmin profile ID for a limited comparison. Retain each historical site ID as `site_id`; otherwise
assign and persist a unique positive JavaScript-safe integer string in the private mapping. Never
infer a link from timestamps. `description: true` opts in to the **entire** Garmin activity description,
including any personal notes. Garmin sharing settings do not control website publication.
With `all_owner_activities: true`, all of the owner's parent activities and descriptions are included,
even those shared privately or with groups. Review this public projection before publishing.
No provider image URLs are saved. Only verified, non-duplicate Cloudflare photos are joined
by `site_id`. Use the normalized gallery receipt with this field.
Check the number of photos outside the snapshot before switching sources. A photo never makes an
otherwise ineligible activity public. No activity, sport or run type is read from the previous cache.

Garmin event types `transportation` and `commuting` add the Commute tag without replacing the sport.
Cycling alone does not imply a commute. Street running is grouped with running.

For runs, set the Garmin event type to Race or add `#longrun` or `#workout` as a separate word in
the Garmin description. The importer writes `run_type` to both recent and archived JSON. Race wins
over tags. Tags are case-insensitive and only read from approved descriptions. Untagged runs default
to `easy`; conflicting tags give a warning and also default to `easy`. Removing a tag takes effect on
the next refresh. The training page and records never infer the type from the name, distance or date.

Other hashtags in approved Garmin descriptions are free training tags for any sport. For example,
`#longrun #Mors2027 #night` sets `run_type: "long"` on a run and `tags: ["mors2027", "night"]`.
Start each tag at the beginning of the description or after whitespace, with a letter after `#`.
Letters, numbers, underscores and internal hyphens are supported. Repeated tags count once per
session. URL fragments and numbered positions are ignored. `#longrun` and `#workout` are reserved
for run types even on non-running activities. Race and Commute still come from Garmin event types.

For races, these tags in the notes fill in the races page and override the race report for each
value they set. Without them, the report's values are used as before:
`#result`/`#results <https link>` (official results), `#race`/`#url`/`#info`/`#website <https link>`
(website), `#position`/`#place 12 of 340` (or `12/340`), `#official 10:03:05` (or `10h03m05s`) and
`#distance 100.5` (km). The first valid value of each kind counts; an invalid value is ignored with a
warning. These tags are never free training tags. Valid race tags are removed from the
notes shown on the site up to the next tag or line end, including free text after the value, together
with the blank lines and spaces they leave; invalid ones stay visible.

A race-calendar entry (`site/race_calendar_YYYY.md`) and a Garmin race pair up when they are the only
ones on that date and the entry is not cancelled. The calendar then shows a `pending` entry as
completed and links it to the report or the race on `/races/`; the entry's `url` becomes the race's
website fallback. Statuses set by hand still win.

In Training, **# Tags** lists counts within the current results. Combine tags to require every tag,
or choose **All years** to include the archive. Links repeat `tag` for each selection, e.g.
`/training/?view=years&sport=Running&type=long&tag=mors2027&tag=night`. Period personal bests
follow the filters; unfiltered all-time comparisons are hidden when filtering by tag.
The tag picker is hidden if there are no more free tags to select. Selected tags remain removable,
including when another filter reduces the result to zero sessions.

Use `elapsedDuration` (including pauses) for activity times, pace, charts and totals.
If the listing omits it, the importer checks the activity details and stops the refresh if
neither provides it. Never substitute timer duration or moving time. `movingDuration` is
optional and shown only as a secondary value on the individual activity.

Every running race (run, trail run or virtual run) gets its route automatically. The official
download is an original recording, not a privacy-filtered public map: Garmin privacy zones do not
apply to it, so mark an activity as a race only when its whole route may be public.
Routes require `trimmed: false` and are excluded if Garmin explicitly reports no polyline.
Garmin sometimes marks a FIT upload as manual. Such a race must also be public, have both GPS
endpoints in its summary and provide a valid original FIT file. Manual entries without a recording stay off the map.
The importer decodes the original FIT or GPX file in memory, keeping up to 2,000 aligned GPS,
elapsed-time and available distance and altitude samples. Gaps remain separate segments.
It never writes the original file, device identifiers or heart rate. The web
map, elevation graph and GPX download use the same points. Inspect the resulting track before release.

For strength sessions, copy the workout into the Garmin activity's `description`. Keep a standalone
`Logged with hevyapp.com` line before the exercise names and `Set 1: …` lines. The importer uses
only this Garmin copy. Replace the block rather than appending another one after an edit.
Changes in Hevy alone have no effect. Multiple marked blocks are left as text to avoid counting
the same sets twice. Only fully parsed workouts count towards records;
ordinary notes are not interpreted as lifts. Image links in Garmin's `activityImages` may expire:
never put them into the public cache. Copying text does not transfer photos.

For an isolated runner with the existing short-lived AWS role, install `boto3` and use `--ssm` with
the existing `AWS_SSM_APP_PATH` Actions secret. Only `GARMIN_API_KEY` is read from that prefix.
The tool never lists the path, writes to Parameter Store or falls back to local keys in this mode.
Without `--ssm`, provide `GARMIN_PERSONAL_API_KEY` via the environment.
Use a **new** output directory for each run:

```sh
python3 tools/fetch_garmin_activities.py /private/mapping.json /private/snapshot --photos /private/gallery.jsonl --pages /private/pages
```

The importer reads the activity listing twice, using the listing directly when complete. For races
and missing fields it reads details only for eligible parent activities and checks
ownership again. Missing approved activities, conflicting mappings, incomplete
pages and HTTP failures (including 429) stop the run. Retry with a fresh snapshot after resolving the
failure. Inspect the excluded counts and reconcile all historical links before switching.
The output contains `_data/{training,training_history,races,run_highlights}.json`, monthly `training/history/` and
derived `training/strength/` files. The site links to the exact Garmin activity via `url`, not `site_id`.
Use `race_activity_id` (the stable site ID) for reports and series. A `strength_digest` links a Garmin description to its
matching strength summary and details.

## First import and scheduled refresh

For the first import, review the complete snapshot outside the checkout. Include only the public
files listed in `sync_garmin.OUTPUTS` and the generated `_data/garmin_media.json` inventory in the site. Never include the private mapping, media receipts,
raw API responses, original recordings, signed URLs or credentials. The Pages build regenerates
strength details and run highlights. Check the rendered site before releasing the workflow.

`fetch-activities.yml` runs hourly on `master` and can also be started manually on `master`.
No activation variable is required. Include the reviewed Garmin-only cache in the same release.
PRs changing only generated activity JSON skip the Netlify preview, which would otherwise
wait for approval until the bot PR closes. The Pages build still runs after the generated
update merges. Mixed changes, including importer or template edits, still run PR checks.
The refresh identifies the owner from known activities still present in Garmin. At least one
must match and all matches must have the same owner. No separate profile secret is needed.
Empty or conflicting listings, failed listing requests and inconsistent galleries stop replacement.
If an activity is added, removed or edited during the two reads, the job discards that
snapshot and tries once more from scratch. Ownership failures are not retried. A discarded
attempt never counts toward deletion or publishes any photos.

Each successful refresh compares two complete listings. A missing activity stays visible
with its race, route and gallery until a second successful refresh confirms its absence.
The first observation is stored as a site ID in `training_history.json` under `pending_removals`;
two reads in the same run count only once. Reappearance clears the pending removal.
An explicit change from Race to another event immediately removes the race and its map,
not the training session. An omitted event type does not count as a change.

A missing GPS track follows the same two-refresh rule without removing the race. A failed
download or unreadable recording keeps the last good route and does not confirm removal.
Other activities still update. Reports and stored Cloudflare files are never deleted by this job.

### Incremental photo sync

`--pages` reads the original verified Pages directory locally, without uploading. The inventory
includes all historical files, even those without a current activity match. It contains public
paths, file hashes, fingerprints of Garmin image references and pending gallery changes, never
signed URLs. Treat the inventory as public. Do not hand-edit it or regenerate it from visible links.

Every scheduled and manual refresh includes photo sync. Before release, review the seed and
publication of new photos, including photos of private and group activities. Configure `CLOUDFLARE_ACCOUNT_ID`
and `CLOUDFLARE_API_TOKEN` as Actions secrets for the existing `moelholm-images` project
([Cloudflare Pages permissions](https://developers.cloudflare.com/pages/how-to/use-direct-upload-with-continuous-integration/)).
The job checks the active deployment and the pinned historical inventory. It sends only missing
new files using the [Wrangler upload protocol](https://github.com/cloudflare/workers-sdk/blob/main/packages/wrangler/src/pages/upload.ts)
and publishes a [complete manifest](https://developers.cloudflare.com/api/pages/deployments/methods/create/).
Public verification
retries briefly while Pages propagates new URLs. An unknown revision, missing old asset
or incomplete inventory still blocks publication.
Do not upload a partial directory manually. Use a single publisher.

Use only the existing production branch of `moelholm-images` and its original
`https://moelholm-images.pages.dev` hostname. No preview branches or alternate hosts.
Each production update includes `/garmin-inventory.json` alongside the WebPs. Its SHA-256
is recorded in the deployment message. Before publishing another batch, the importer checks
that digest, retains any files missing from Git and verifies their WebPs before recording
them. This recovers from a lost generated-data update without re-downloading the originals.
An unavailable or inconsistent checkpoint blocks replacement rather than dropping files.

Activities already linked to photos in the original Cloudflare archive keep their entire
gallery unchanged. Garmin copies and later additions are ignored for those galleries only;
activity details still update. For all other activities, reuse the Garmin image reference
fingerprint across changes to URL signatures and expiry times.

The listing can say `hasImages=false` even for activities with photos. For Garmin galleries, read `activityImages`
from the activity details for new activities, the 30 most recent, races, pending removals
and positive flags on every run. Recheck other activities in 72 rotating hourly groups by
site ID. Skipped hours are revisited on the next cycle. Only an explicit list can confirm
removal; a missing field is not an empty gallery.

The image reader accepts HTTPS Garmin image hosts and the exact `garmin-connect-prod`
bucket in both S3 URL forms (bucket in the host or first path segment), including regional
endpoints, without redirects. An invalid reference, 403 or unavailable image triggers one
fresh activity detail read. Only retry with the same photo count. If a refreshed original
is missing or denied, try its Garmin medium then small image in an empty gallery. Existing
galleries can reuse known variants but never substitute a new smaller image. Rejected
hosts and recovery counts are logged without signed URLs. The reader converts JPEG, PNG
and WebP to metadata-free WebP, at most 2048 pixels on the longest edge. New links enter
`photos` only after verification on the public host. If a photo still fails after the fresh
read, the others publish, previously linked photos stay, and a warning names the photo. Such a
run never counts as evidence of removal, and the photo is retried on later runs. Other media
failures warn and retain the previous gallery without stopping activity updates.
The separate **Check Garmin photo import** job in the generated-content workflow fails
on any retained gallery or missing scan summary, not on individual unavailable photos. It runs alongside the activity merge,
so ordinary activity changes can still ship. Check the linked fetch run for the affected
IDs, then verify the live `/training/photos.json` and referenced WebPs after deployment.

Only new Garmin images are subject to unlinking. Two complete refreshes confirming absence
remove the **link** from the activity and race, not the file. The URL remains publicly accessible.
Restoring the photo can reuse the same link. Historic photos are never inferred from Garmin's list.

# Image Tools

This folder contains small utilities to prepare images for the site.

- HEIC to JPEG converter (date-based, square 600x600 for posts)
- Generic image resizer (JPG/PNG), aspect-fit with compression for banners/frontpage images

## 1) HEIC to JPEG (square 600x600 for posts)

Quick start:

```bash
python3 tools/convert_heic_photos.py <photo_directory> [output_base_directory]
```

Examples:

```bash
# Most common usage - photos will be organized by date automatically
python3 tools/convert_heic_photos.py _temp_photos

# Custom output directory
python3 tools/convert_heic_photos.py _temp_photos img_running

# From any directory
python3 tools/convert_heic_photos.py ~/Desktop/race_photos
```

What it does:

1. Reads HEIC/HEIF files from input directory
2. Extracts date taken from EXIF
3. Creates date directories like `img_running/YYYY-MM-DD/`
4. Center-crops to square and resizes to exactly 600x600 (no stretching)
5. Saves as high-quality JPEG (95%)

Output structure:

```
img_running/
├── 2025-08-16/
│   ├── IMG_7671.jpg
│   ├── IMG_7672.jpg
│   └── ...
├── 2025-08-15/
│   ├── IMG_7650.jpg
│   └── ...
└── ...
```

## 2) Generic Image Resizer (JPG/PNG)

Use this for non-HEIC images (JPG/PNG) or when you need a single web‑friendly image (e.g., frontpage image or banner).

Quick start:

```bash
python3 tools/resize_image.py <input_path> <output_path> [--max-width N] [--max-height N] [--quality Q]
```

Defaults:
- max-width: 1600
- max-height: 1000
- quality: 85

Features:
- Preserves aspect ratio (no stretching)
- Auto-orients via EXIF
- Strips metadata
- Optimized/progressive JPEG output

Examples:

```bash
# Create a web-friendly frontpage image from a JPG/PNG
python3 tools/resize_image.py ./temp/IMG_9626.JPG ./img_running/frontpage.jpg --max-width 1600 --max-height 1000 --quality 85

# Smaller banner variant
python3 tools/resize_image.py ./temp/IMG_9626.JPG ./img_running/frontpage.jpg --max-width 1400 --max-height 900
```
