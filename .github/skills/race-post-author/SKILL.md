---
name: race-post-author
description: "Create and edit running race reports and nano-race-note posts using Strava, Mastodon and calendar data. Use when writing posts, processing race photos, updating results, or maintaining race-map locations."
argument-hint: "Specify the race name and whether it should be a nano-race-note or full post"
---

# Running Race Post Author

Create engaging, enthusiastic running race blog posts (either compact `nano-race-note` posts or full race reports) in `site/blog_collections/_running/`.

When updating this skill, use “the author” rather than a name or account handle. Keep personal details and language preferences out of the instructions and examples; preserve concrete paths, photo dimensions, and post formats.

## When to Use

- The user asks to create a new running race blog post, mini post, or nano post (`nano-race-note`)
- The user uploads race photos to be converted, cropped, and placed into a race post
- The user wants to update race metadata or mark a race as completed in `site/race_calendar_YYYY.md`
- The user wants to update race locations used by the maps

## Step-by-Step Procedure

### 0. Start the Dev Server First

Always make sure the Jekyll dev server is running at the start of a race-post session, without being asked:
- Check `lsof -i :4000 -sTCP:LISTEN -t`; if nothing is listening, start `./tools/dev-server.sh` in async mode.
- Give the user the preview path (`/blog/running/YYYY/MM/DD/race_name`) as soon as the draft exists.

### 1. Proactively Gather Race Data (Before Asking the User)

Automatically extract the race details from the repository before asking the user for missing information:

1. **Race Calendar**: Check `site/race_calendar_YYYY.md` for `date` (`race_date`), `distance`, and `url` (`race_website`).
2. **Strava activity**: Find the race in `site/_data/races.json` (all races; recent ones are also in `site/_data/training.json`, older ones in `site/training/history/YYYY-MM.json`) by `date`. It has `id`, `url`, `distance`, `elevation`, `elapsed`, `photos` and the personal race notes in `description` (official time, position, weather, bonks, aid station shoutouts).
3. **Mastodon toots**: Check `site/blog_collections/_toots/` around `race_date` for toots from race day and the day after. It only keeps the 10 most recent items, and Codespaces clones are shallow (`grafted`). For older races, fetch git history back to the race date and read the toots from race week:
   ```bash
   git fetch --shallow-since="<race_date_minus_1_day>" origin master
   git log --since="<race_date>" --until="<race_date_plus_4_days>" --oneline -- site/blog_collections/_toots/
   git show <commit>:site/blog_collections/_toots/...
   ```
4. **Previous Editions**: Look up the race's series in `site/_data/race_series.yml` and search `site/blog_collections/_running/` for previous editions of the same race to link back and compare times/experiences naturally.

### 2. Update the Race Calendar

In `site/race_calendar_YYYY.md`, update the race entry:
- Set `blog_url: "/blog/running/YYYY/MM/DD/race_name"` (matching the blog post `date`, not `race_date`)
- Set `status: "completed"`

### 3. Link the Race to Its Series

Editions on the Races page are linked only through `site/_data/race_series.yml` (series name to quoted Strava activity ids):
```yaml
mors-100-miles: ["15724818429", "20151971419"]
```
- The Strava activity id is the `id` of the race in `site/_data/races.json`, or the number at the end of its Strava activity URL. If the import has not picked the race up yet, ask for the Strava link.
- Add the id to the existing series when it is the same race at the same distance. When an earlier edition exists but no series yet, create one with both ids.
- Leave out one-off races and editions over a different distance (for example a 100-mile and a 50 km edition).
- Check the result on `/races/`: the race's Edition panel lists the other editions.

### 4. Create the Blog Post File

- **File path**: `site/blog_collections/_running/<blog-post-date>-race_name.md` (e.g. `2026-10-24-race_mors_100_miles.md`)
- Use the blog post publication `date` in the filename (which determines the permalink `/blog/running/YYYY/MM/DD/race_name`).
- The `date` time must already be in the past (convert to UTC) when the PR is merged. Jekyll skips future-dated posts, but the calendar's `blog_url` still links to them, which gives a 404 on the live site.
- Add `race_location`, `race_country`, `race_latitude`, and `race_longitude` for every mapped race. Use the actual race start city or venue (not a broad nearby region); the race maps use these fields for marker placement.
- `duration_formatted` and `distance_km` are the official values; the Races page, dashboard and edition comparison use them instead of the recorded Strava time and GPS distance.
- Map type filters are derived from race tags: races without `trailrunning` are classified as road, while trail races retain trail classification. Do not maintain a hard-coded list of road races.

#### Front Matter Structure

```yaml
---
layout: post
title: "Race Name Year"
description: "Race notes for Race Name Year"
date: YYYY-MM-DD HH:MM:SS +0200
race_date: YYYY-MM-DD
comments: true
tags: race running ultrarunning nano-race-note  # omit nano-race-note for full posts; use halfmarathon/marathon/trailrunning as appropriate
distance_km: 160  # integer km
elevation_gain_m: 1423  # optional if negligible
duration_formatted: '17h47m18s'  # official / elapsed time, NEVER moving time
race_results_official: "URL"
race_results_strava: "https://www.strava.com/activities/<strava_id>/overview"
race_website: "URL"
race_location: "City or race venue"
race_country: "Country"
race_latitude: 55.6761
race_longitude: 12.5683
---
```

#### Race Summary Table Include

Place immediately after the intro paragraph:

```liquid
{% capture rows %}
Race|Race Name Year;
Date|{{ page.race_date }};
Www|[{{ page.race_website }}]({{ page.race_website }});
Type|Road;
Position|X of Y finishers;
Duration|{{ page.duration_formatted }};
Distance|{{ page.distance_km }}k;
{% endcapture %}
{% assign rows_array = rows | split: ";" %}
{% include blog_race_summary.html rows=rows_array %}
```

- Do NOT include DNF/DNS counts in `Position`.
- Do NOT use `(no trails)` clarifications in `Type`.

---

### 5. Choose Post Structure: `nano-race-note` vs Full Report

#### Option A: `nano-race-note` Structure (Compact Mini Post)

Keep the structure tight and punchy:
1. **Intro sentence**: 1–2 sentences introducing the race and linking to previous year(s) if applicable.
2. **Race summary include**: `{% include blog_race_summary.html rows=rows_array %}`
3. **`### Nano Summary ⚡️`**: 1–2 short paragraphs covering the official time/PB comparison, weather/bonks, volunteer appreciation, and friend/family surprises.
4. **`### Impressions 📸`**: Exactly **three** sections — `🚌 Pre-race...`, `🚀 Race...`, `🏅 Post-race...` — never more sub-sections (no extra bold lead-ins for bib pickup, start, finish, etc.). Put any extra context in a short 1–2 sentence preface paragraph under each lead-in instead. Include as many photos as possible (exclude only near-duplicates, blurry/accidental shots and off-topic photos), and split large sections into several consecutive photo tables of ~4–6 images each (even counts), like `2026-10-24-race_mors_100_miles.md`:
   ```liquid
   ### Impressions 📸

   <strong>🚌 Pre-race...</strong>

   {% capture _photos %}
   2026-09-12_001_small.jpg
   2026-09-12_002_small.jpg
   {% endcapture %}
   {% include blog_race_photo_table.html images=_photos %}

   <strong>🚀 Race...</strong>

   {% capture _photos %}
   2026-09-12_003_small.jpg
   2026-09-12_004_small.jpg
   {% endcapture %}
   {% include blog_race_photo_table.html images=_photos %}

   <strong>🏅 Post-race...</strong>

   {% capture _photos %}
   2026-09-12_005_small.jpg
   2026-09-12_006_small.jpg
   {% endcapture %}
   {% include blog_race_photo_table.html images=_photos %}
   ```
5. **`### Recommended? 👏🏻`**: Enthusiastic recommendation in fluent prose ending with a standalone star-rating line (e.g., `This one gets my top rating: ⭐️⭐️⭐️⭐️⭐️`).

#### Option B: Full Race Report Structure

1. **Introduction & Race Summary Table**
2. **Pre-race / Race Narrative**: Chronological first-person storytelling with year-over-year comparisons woven naturally into the text, plus photo tables (`{% include blog_race_photo_table.html images=_photos %}`) placed chronologically.
3. **Volunteer Appreciation & Finish / Recovery**
4. **`### Recommended? 👏🏻`**: Fluent recommendation ending with star rating.

---

### 6. Photo Processing Workflow

0. **Getting the photos into the agent environment**: For a full photo set, ask for a ZIP of the originals (keep EXIF) as a **draft release** asset. Get the repository URL with `gh repo view --json url -q .url` and append `/releases/new` to share the upload link. Use **Attach binaries**, not **Add files** beside the release notes. Save as a draft; do not publish.

   From a computer with the GitHub CLI, the alternative is:
   ```bash
   gh release create <race>-photos-tmp --draft \
     --title "tmp: <race> photos" "/path/to/Photos.zip"
   ```
   Then download and unzip it in the agent environment, skipping the Live Photo `.MP4` clips:
   ```bash
   mkdir -p /tmp/kp && gh release download <race>-photos-tmp --dir /tmp/kp --clobber
   (cd /tmp/kp && unzip -q -o *.zip -d src -x '*.MP4' '*.mp4')
   ```
   Run the `gh` commands from the repository checkout. Keep the release until the photo selection is final. If the agent token cannot delete it, ask the contributor to run `gh release delete <race>-photos-tmp --yes --cleanup-tag`.
   If `pip install` is blocked (PEP 668), install Pillow/pillow-heif into a venv: `python3 -m venv /tmp/venv && /tmp/venv/bin/pip install -q pillow pillow-heif`.
1. **Image Folder**: Store images in `site/img_running/<blog-post-date>/` using the post `date` (NOT `race_date`), because `site/_includes/blog_race_photo_table.html` resolves `/img_running/{{ page.date | date: "%Y-%m-%d" }}/`.
2. **Convert everything to exactly 600×450** (HEIC/PNG/JPG; do NOT rely on CSS to equalize heights):
   - **Landscape photos** (`w >= h`): cover-crop (scale to fill, center-crop).
   - **Portrait photos and screenshots** (any orientation): never crop — keep the whole image (contain-fit) centered on a blurred cover-crop of itself. Cropping portraits cuts off heads and screenshot content. Screenshots are detected as PNGs or images without an EXIF camera `Make`.
   ```python
   import os, re
   from PIL import Image, ImageOps, ImageFilter
   import pillow_heif
   pillow_heif.register_heif_opener()

   src_dir = '<upload_folder>'
   out_dir = 'site/img_running/<blog-post-date>/'
   race_date = '<race_date>'
   tw, th = 600, 450
   os.makedirs(out_dir, exist_ok=True)
   written = set()
   for f in sorted(os.listdir(src_dir)):
       if f.startswith('.'):
           continue
       src = Image.open(os.path.join(src_dir, f))
       is_screenshot = f.lower().endswith('.png') or not src.getexif().get(271)
       im = ImageOps.exif_transpose(src).convert('RGB')
       w, h = im.size
       s = max(tw / w, th / h)
       cover = im.resize((round(w * s), round(h * s)), Image.Resampling.LANCZOS)
       l, t = (cover.width - tw) // 2, (cover.height - th) // 2
       out = cover.crop((l, t, l + tw, t + th))
       if h > w or is_screenshot:
           out = out.filter(ImageFilter.GaussianBlur(18))
           fg = im.copy()
           fg.thumbnail((tw, th), Image.Resampling.LANCZOS)
           out.paste(fg, ((tw - fg.width) // 2, (th - fg.height) // 2))
       stem = re.sub(r'^img_?', '', os.path.splitext(f)[0].lower())
       stem = re.sub(r'[^a-z0-9_-]+', '_', stem)
       name = f'{race_date}_{stem}_small.jpg'
       if name in written or os.path.exists(os.path.join(out_dir, name)):
           raise SystemExit(f'Refusing to overwrite {name} (from {f})')
       written.add(name)
       out.save(os.path.join(out_dir, name), 'JPEG', quality=95, optimize=True, progressive=True)
   ```
3. **Flag questionable photos — ask, don't decide silently**: Before placing photos, review EXIF date/GPS and a contact sheet, then present a short list of photos that may not belong and let the user answer yes/no per photo. Flag:
   - Photos taken outside the race trip (e.g. at home, the day before departure) by EXIF timestamp/GPS
   - Near-duplicates of the same motif (suggest which one to keep)
   - Off-topic or low-value shots (blurry, accidental, unrelated)
   - Portraits where a person may end up awkwardly framed
   Only include/exclude flagged photos after the user confirms.
   Split photos into Pre-race / Race / Post-race by EXIF time against the Strava activity start (`date`) and finish (start + `elapsed_time_s`), not by guessing from the motif.
4. **Even grids**: Every `_photos` block must contain an even number of images so no table ends with a lonely single-image row. Rebalance across blocks after adding/removing photos.
5. **Clean Up**: Delete original source files from the workspace root/upload folder once converted.
6. **Inspecting Images (10-Image Model Limit)**:
   - Never call `view_image` on more than **10 images** in a single turn/conversation (the model supports a maximum of 10 images per request and will fail with `Too many images in request`).
   - Instead, inspect EXIF metadata via a Python script and, if visual inspection is needed, generate 1–2 composite contact sheets (thumbnails with filename labels in `/tmp/`) and view only those contact sheets.

### 7. Writing Style & Validation

- Casual, happy, enthusiastic first-person tone with liberal emoji use (🤩👏🏻🥳🚀🌧️🥶☕️🙏🏻🤠😅).
- Keep prose fluent and natural in the author's first-person voice. Avoid all-caps emphasis, awkward note-like fragments, and referring to the author in the third person.
- For pull-request changes, push the branch and let `.github/workflows/pr-preview.yml` run its Ruby 3.1 build (`cd site && bundle install && bundle exec jekyll build --drafts --future`). This is the canonical preview validation.
- A local build is optional. If the machine's Ruby is incompatible with locked gems, do not change `Gemfile.lock` just to make the local build work; use the PR action, or an ephemeral Ruby 3.1 container if immediate local validation is useful.
- For interactive local review, use `./tools/dev-server.sh`.
