const { test, expect, platformData } = require("./fixtures");
const { useGarminFixture, archive, recent, today } = require("./garmin-fixture");

const sessions = (page) => page.locator("[data-sessions] .pf-item");

test.beforeEach(async ({ page }) => {
  await useGarminFixture(page);
  await page.clock.setFixedTime(new Date(today + "T12:00:00Z"));
});

test("hybrid bars show the weekly mix and open the corresponding week", async ({ page, problems }) => {
  await page.goto("/training/");
  const panel = page.locator("[data-hybrid]");
  const weeks = panel.locator(".pf-bar");
  await expect(weeks).toHaveCount(2);
  await expect(weeks.last().locator("rect")).toHaveCount(3);
  await weeks.last().focus();
  await expect(panel.locator(".pf-tip")).toContainText("Running 1 h 10 min");
  await expect(panel.locator(".pf-tip")).toContainText("Strength 1 h 10 min");
  await expect(panel.locator(".pf-tip")).toContainText("Conditioning (HYROX) 1 h 10 min");
  await weeks.last().press("Enter");
  await expect(page).toHaveURL(/view=week&date=2026-12-07/);
  await expect(panel).toBeVisible();
  await expect(panel).toContainText("Hours per day");
  await expect(weeks).toHaveCount(7);
  await expect(weeks.first()).toHaveAttribute("aria-label", /^Mon 7 Dec/);
  await expect(weeks.last()).toHaveAttribute("aria-label", /^Sun 13 Dec/);
  await weeks.nth(3).click();
  await expect(panel.locator(".pf-tip")).toContainText("Running 35 min");
  await expect(panel.locator(".pf-tip")).toContainText("Conditioning (HYROX) 1 h 10 min");
  await expect(page).toHaveURL(/view=week&date=2026-12-07/);
  await page.goBack();
  await expect(panel).toContainText("Hours per week");
  await page.locator('[data-sports] [data-value="Strength"]').click();
  await expect(panel).toBeHidden();
  expect(problems).toEqual([]);
});

test("a week without hybrid time can still be opened from the chart", async ({ page }) => {
  await page.goto("/training/?view=year&date=2025-12-31");
  const empty = page.locator("#hybrid-chart .pf-bar").nth(6);
  await empty.focus();
  await expect(page.locator("#hybrid-chart .pf-tip")).toContainText("Running 0 min");
  await empty.press("Enter");
  await expect(page).toHaveURL(/view=week&date=2025-02-10/);
  await expect(page.locator("#hybrid-chart .pf-bar")).toHaveCount(7);
});

test("an unmarked run stays easy even if its title suggests a long run or workout", async ({ page }) => {
  await page.goto("/training/?view=year&date=2026-12-12&sport=Running&type=easy");
  const run = page.locator('[data-sessions] [data-activity="910012"]');
  await expect(run.locator(".pf-tag")).toHaveText("Easy run");
  await run.click();
  await expect(page.locator("[data-activity-dialog] .pf-tags .pf-tag")).toHaveText("Easy run");
});

test("commute is an extra tag, not a replacement for the sport or long run", async ({ page, problems }) => {
  await page.goto("/training/?view=week&date=2026-11-07");
  const ride = page.locator('[data-sessions] [data-activity="930000"]');
  await expect(ride.locator(".pf-tag")).toHaveText(["Ride", "Commute"]);
  await ride.click();
  const tags = page.locator("[data-activity-dialog] .pf-tags .pf-tag");
  await expect(tags).toHaveText(["Ride", "Commute"]);
  await page.goto("/training/?activity=920004");
  await expect(tags).toHaveText(["Long run", "Commute"]);
  expect(problems).toEqual([]);
});

test("old HYROX links select the same Conditioning group as the charts", async ({ page }) => {
  await page.goto("/training/?sport=HYROX%20training");
  await expect(page.locator('[data-sports] [aria-pressed="true"]')).toHaveText("Conditioning (HYROX)");
  await expect(page.locator("[data-sport-split] .pf-legend strong")).toHaveText("Conditioning (HYROX) · 100%");
  await expect(page.locator("[data-summary]")).toHaveText("6 sessions");
});

test("filters by sport and run type", async ({ page, problems }) => {
  await page.goto("/training/?view=year");
  const data = await platformData(page);
  const recent = await page.evaluate(rows => {
    const r = PlatformCore.rangeOf("year", new Date().toISOString().slice(0, 10));
    return rows.filter(a => a.date >= r.from && a.date <= r.to).length;
  }, data.activities);
  await expect(page.locator("[data-summary]")).toHaveText(`${recent} sessions`);
  await expect(sessions(page)).toHaveCount(12);
  const pages = Math.ceil(recent / 12);
  if (pages > 6) {
    await expect(page.locator("[data-pages] a")).toHaveCount(4);
    await expect(page.locator("[data-pages] .pf-pager__gap")).toHaveCount(1);
  }
  const first = await sessions(page).first().getAttribute("data-activity");
  await page.getByRole("link", { name: "Page 2" }).click();
  await expect(sessions(page)).toHaveCount(12);
  await expect(sessions(page).first()).not.toHaveAttribute("data-activity", first);
  await expect(page).toHaveURL(/page=2$/);
  await page.goBack();
  await expect(sessions(page).first()).toHaveAttribute("data-activity", first);
  await page.goForward();
  await expect(page.getByRole("link", { name: "Page 2" })).toHaveAttribute("aria-current", "page");

  await expect(page.locator("[data-run-types]")).toBeHidden();
  await page.locator('[data-sports] [data-value="Strength"]').click();
  await expect(page).not.toHaveURL(/page=2/);
  await expect(page.locator("[data-run-types]")).toBeHidden();
  await expect(sessions(page).locator(".pf-tag").first()).toHaveText("Strength");
  await expect(page.locator("[data-sport-split] .pf-legend li")).toHaveText([/^Strength · 100%/]);
  await expect(page.locator("[data-run-panel]")).toBeHidden();

  await page.locator('[data-sports] [data-value="Running"]').click();
  await expect(page.locator("[data-run-types]")).toBeVisible();
  await expect(page.locator("[data-run-panel]")).toBeVisible();
  await page.locator('[data-run-types] [data-value="long"]').click();
  await expect(sessions(page).locator(".pf-tag").first()).toHaveText("Long run");
  await expect(page).toHaveURL(/sport=Running&type=long/);
  expect(problems).toEqual([]);
});

test("period overview switches between general, running and precomputed strength totals", async ({ page }) => {
  // A browser may still have the previous release at the old, unversioned URL.
  await page.route(url => url.pathname === "/js/training.js" && !url.search,
    route => route.fulfill({ contentType: "application/javascript", body: 'document.querySelector("[data-stats]").textContent = "Longest run";' }));
  const requests = [];
  page.on("request", req => { if (req.url().includes("/training/strength/")) requests.push(new URL(req.url()).pathname); });
  await page.goto("/training/");
  const cards = page.locator("[data-stats] .pf-stat");
  await expect(cards.first().locator("span").first()).toHaveText("Sessions");
  await expect(cards.nth(2)).toContainText("Per week");
  await expect(cards.nth(3)).toContainText("Active days");
  await page.locator('[data-sports] [data-value="Running"]').click();
  await expect(cards.nth(2)).toContainText("Distance");
  await expect(cards.nth(3)).toContainText("Climbing");
  expect(requests).toEqual(["/training/strength/2026-12.json"]);
  await page.locator('[data-sports] [data-value="Strength"]').click();
  await expect(cards).toHaveCount(4);
  await expect(cards.nth(2).locator("strong")).toHaveText("2");
  await expect(cards.nth(2)).toContainText("From 1 of 3 sessions");
  await expect(cards.nth(3).locator("strong")).toHaveText("350 kg");
  expect(requests.sort()).toEqual(["/training/strength/2026-12.json", "/training/strength/records.json", "/training/strength/summary/2026-12.json"]);
});

test("steps through weeks and months, and the heatmap opens a day's week", async ({ page, problems }) => {
  await page.goto("/training/");
  await expect(page.locator('[data-views] [data-value="month"]')).toHaveAttribute("aria-pressed", "true");
  const headings = page.locator("[data-best-period]");
  await expect(headings).toHaveText(["Dec 2026", "Dec 2026"]);
  await expect(page.locator("[data-volume] .pf-bar")).toHaveCount(31);
  await expect(page.locator('[data-step="-1"]')).toBeEnabled();

  await page.locator('[data-views] [data-value="week"]').click();
  await expect(page.locator("[data-volume] .pf-bar")).toHaveCount(7);
  await expect(page.locator('[data-step="1"]')).toBeDisabled();
  await expect(page.locator("[data-range-label] strong")).toHaveText("Week 50");
  await expect(headings).toHaveText(["Week 50, 2026", "Week 50, 2026"]);
  await expect(page.locator("[data-range-label] small")).toHaveText("7 – 13 Dec 2026");
  const thisWeek = await page.locator("[data-range-label]").textContent();
  await page.locator('[data-step="-1"]').click();
  await expect(page.locator("[data-range-label]")).not.toHaveText(thisWeek);
  await expect(page).toHaveURL(/view=week&date=/);
  await page.locator('[data-step="1"]').click();
  await expect(page.locator("[data-range-label]")).toHaveText(thisWeek);

  await page.locator('[data-views] [data-value="month"]').click();
  expect(await page.locator("[data-volume] .pf-bar").count()).toBeGreaterThanOrEqual(28);

  const cell = page.locator("[data-heatmap] rect").nth(30);
  const date = await cell.getAttribute("data-day");
  await cell.click();
  await expect(page).toHaveURL(new RegExp(`view=week&date=${date}`));
  await expect(page.locator("[data-heatmap] rect.is-in")).toHaveCount(7);
  await page.locator('[data-views] [data-value="year"]').click();
  await expect(headings).toHaveText(["2026", "2026"]);
  expect(problems).toEqual([]);
});

test("exercise progress links a period estimate to its source set and session", async ({ page, problems }) => {
  await page.goto("/training/?sport=Strength&exercise=Missing");
  await page.locator('[data-progress] [data-lift][aria-pressed="true"]').click();
  await expect(page).toHaveURL(/exercise=Bench\+Press/);
  await page.goto("/training/?view=year&sport=Strength&exercise=Pause+Squat");
  const panel = page.locator("[data-progress]");
  await expect(panel.getByRole("button", { name: "OHP", exact: true })).toBeVisible();
  await expect(panel.locator("details")).toHaveAttribute("open", "");
  await expect(panel.getByRole("button", { name: "Pause Squat" })).toHaveAttribute("aria-pressed", "true");
  const records = page.locator("[data-record-panel]");
  await records.getByRole("button", { name: "Deadlift", exact: true }).click();
  await expect(panel.locator("[data-current-lift]")).toHaveText("Pause Squat");
  await expect(panel.locator("[data-progress-set]")).toContainText("55.0 kg");
  const bench = panel.getByRole("button", { name: "Bench Press", exact: true });
  await bench.focus();
  await bench.press("Enter");
  await expect(bench).toBeFocused();
  await expect(records.locator("[data-record-lift]")).toHaveText("Deadlift (Barbell)");
  await expect(page).toHaveURL(/exercise=Bench\+Press/);
  await page.locator("[data-sport-split] .pf-legend a", { hasText: "Strength" }).click();
  await expect(panel.getByRole("button", { name: "Bench Press" })).toHaveAttribute("aria-pressed", "true");
  await expect(records.locator("[data-record-lift]")).toHaveText("Deadlift (Barbell)");
  await expect(panel.locator("[data-progress-set]")).toContainText("Set 2: 50 kg × (1 + 4/30) → 56.7 kg");
  const point = panel.locator(".pf-bar").first();
  await point.focus();
  await point.press("Enter");
  await expect(panel.locator("[data-progress-set]")).toContainText("Set 1: 40 kg × (1 + 3/30) → 44.0 kg");
  const openSession = panel.getByRole("button", { name: "Open session" });
  const explanation = await panel.locator("[data-progress-set] > span").boundingBox();
  expect((await openSession.boundingBox()).y - explanation.y - explanation.height).toBeGreaterThanOrEqual(10);
  await openSession.click();
  await expect(page.locator("[data-activity-dialog] h2")).toHaveText(recent[17].name);
  await page.keyboard.press("Escape");
  await page.locator('[data-sports] [data-value="Running"]').click();
  await expect(panel).toBeHidden();
  await expect(page.locator("[data-record-panel]")).toBeHidden();
  expect(problems).toEqual([]);
});

test("weight and volume share the chart and link archived all-time records to their session", async ({ page }) => {
  await page.goto("/training/?sport=Strength&exercise=Bench+Press");
  const panel = page.locator("[data-progress]");
  const caption = panel.locator("[data-progress-caption]");
  await expect(caption).toHaveText("Highest estimated 1RM per session");
  await panel.getByRole("button", { name: "Max weight", exact: true }).click();
  await expect(caption).toHaveText("Heaviest weight lifted per session");
  await expect(panel.locator("[data-progress-set]")).toContainText("50 kg × 4 reps → 50.0 kg");
  await panel.getByRole("button", { name: "Max set volume" }).click();
  await expect(page).toHaveURL(/measure=volume/);
  await page.reload();
  await expect(caption).toHaveText("Highest weight × reps in a single set per session");
  await expect(panel.locator("[data-progress-set]")).toContainText("50 kg × 4 reps → 200.0 kg");
  await expect(panel.getByText("Epley formula")).toBeHidden();
  const records = page.locator("[data-progress] + [data-record-panel]");
  const values = records.getByRole("row", { name: /Max set volume/ }).getByRole("link");
  await expect(values.first()).toContainText("200.0 kg");
  await expect(values.last()).toContainText("720.0 kg");
  await values.last().focus();
  await values.last().press("Enter");
  await expect(page.locator("[data-activity-dialog]")).toContainText("60 kg × 12 reps");
  await page.keyboard.press("Escape");
  await expect(values.last()).toBeFocused();
});

test("run highlights respect type and open the winning archived run or calendar week", async ({ page, problems }) => {
  await page.goto("/training/?sport=Running&type=workout");
  const card = page.locator("[data-run-highlights]");
  const longest = card.getByRole("row", { name: /Longest run/ }).getByRole("link");
  const elapsed = card.getByRole("row", { name: /Longest elapsed time/ }).getByRole("cell");
  await expect(elapsed.nth(0).getByRole("link")).toContainText("0:35:00");
  await expect(elapsed.nth(1).getByRole("link")).toContainText("0:35:00");
  await expect(longest.first()).toContainText("5.2 km");
  await expect(longest.last()).toContainText("40 km");
  await longest.last().click();
  await expect(page.locator("[data-activity-dialog] h2")).toHaveText("Synthetic test session 920016");
  await page.keyboard.press("Escape");
  await expect(longest.last()).toBeFocused();
  const week = card.getByRole("row", { name: /Most km in a week/ }).getByRole("link").last();
  await expect(week).toContainText("Week 3, 2025");
  await week.click();
  await expect(page).toHaveURL(/view=week&date=2025-01-13&sport=Running&type=workout/);
  await expect(page.locator("[data-stats]")).toContainText("40 km");
  await page.locator('[data-run-types] [data-value=""]').click();
  await expect(card.getByRole("row", { name: /Most km in a week/ }).getByRole("link").last()).toContainText("45.2 km");
  await page.locator('[data-sports] [data-value=""]').click();
  await expect(card).toBeHidden();
  expect(problems).toEqual([]);
});

test("free tags combine across sports, narrow run types and survive a shared URL", async ({ page, problems }) => {
  await page.goto("/training/");
  await page.getByRole("button", { name: "# Tags" }).click();
  const search = page.getByRole("searchbox", { name: "Search tags" });
  const options = page.locator("[data-tag-options]");
  await expect(search).toBeFocused();
  await expect(options).not.toContainText(/#longrun|#workout/);
  await search.fill("#MoR");
  await expect(options.getByRole("button")).toHaveText(["#mors2027 (3)"]);
  await search.press("Enter");
  await expect(page.locator("[data-summary]")).toHaveText("3 sessions");
  await expect(page.locator("[data-sport-split] .pf-legend li")).toHaveCount(2);
  await page.locator('[data-sports] [data-value="Running"]').click();
  await expect(sessions(page)).toHaveCount(2);
  await expect(page.locator('[data-sports] [aria-pressed="true"]')).toBeInViewport({ ratio: 1 });
  await page.locator('[data-run-types] [data-value="long"]').click();
  await expect(sessions(page)).toHaveCount(1);
  await expect(sessions(page)).toContainText("Long run");
  await page.locator("[data-sessions]").getByRole("button", { name: "#løb" }).click();
  await expect(page.locator("dialog")).not.toBeVisible();
  await expect(page).toHaveURL(/type=long&tag=mors2027&tag=l%C3%B8b/);
  await page.reload();
  await expect(sessions(page)).toHaveAttribute("data-activity", "910004");
  await page.getByRole("button", { name: "Remove #løb" }).click();
  await page.locator('[data-run-types] [data-value=""]').click();
  await expect(sessions(page)).toHaveCount(2);
  await expect(page.locator("[data-stats]")).toContainText("1 h 10 min");
  expect(problems).toEqual([]);
});

test("the tag picker disappears when there are no free tags left to choose", async ({ page }) => {
  await page.goto("/training/?sport=Strength");
  const toggle = page.locator("[data-toggle-tags]");
  const search = page.locator("[data-tag-search]");
  await expect(page.locator("[data-summary]")).toHaveText("3 sessions");
  await expect(toggle).toBeHidden();
  await page.locator('[data-sports] [data-value="Running"]').click();
  await toggle.click();
  await search.fill("unmatched");
  await expect(search).toBeVisible();
  await search.fill("");
  await page.locator('[data-run-types] [data-value="workout"]').click();
  await page.locator('[data-tag-options] [data-tag="night"]').click();
  await page.locator('[data-tag-options] [data-tag="mors2027"]').click();
  await expect(toggle).toBeHidden();
  await expect(search).toBeHidden();
  await page.locator('[data-sports] [data-value="Strength"]').click();
  await expect(page.locator("[data-summary]")).toHaveText("0 sessions");
  await page.getByRole("button", { name: "Clear tags" }).click();
  await expect(toggle).toBeHidden();
  await page.locator('[data-sports] [data-value="Running"]').click();
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await expect(toggle).toBeVisible();
});

test("all years combines tagged archive and recent sessions and keeps tags on drill-down", async ({ page, problems }) => {
  await page.goto("/training/?tag=Mors2027&tag=night&tag=night&tag=workout");
  await expect(sessions(page)).toHaveCount(1);
  await page.getByRole("button", { name: "All years" }).click();
  await expect(sessions(page)).toHaveCount(2);
  await expect(page.locator("[data-volume-title]")).toHaveText("Time per year");
  await page.locator("[data-volume] .pf-bar").first().click();
  await expect(page).toHaveURL(/view=year&date=2025-.*&tag=mors2027&tag=night$/);
  await expect(sessions(page)).toHaveAttribute("data-activity", "920012");
  await page.locator('[data-sports] [data-value="Strength"]').click();
  await expect(page.locator("[data-summary]")).toHaveText("0 sessions");
  await page.getByRole("button", { name: "Clear tags" }).click();
  await expect(page).not.toHaveURL(/tag=/);
  await expect(sessions(page).first()).toBeVisible();
  expect(problems).toEqual([]);
});

test("run types are deep-linkable from the run type chart", async ({ page, problems }) => {
  await page.goto("/training/");
  await page.locator("[data-run-split] .pf-legend a", { hasText: "Workout" }).click();
  await expect(page).toHaveURL(/type=workout/);
  await expect(page.locator('[data-run-types] [data-value="workout"]')).toHaveAttribute("aria-pressed", "true");
  await expect(sessions(page).locator(".pf-tag").first()).toHaveText("Workout");
  expect(problems).toEqual([]);
});

test("unknown view or date in the address falls back to the month view", async ({ page, problems }) => {
  await page.goto("/training/");
  const latest = (await platformData(page)).activities.map((a) => a.date).sort().pop();
  const later = new Date(Date.parse(latest) + 10 * 864e5).toISOString().slice(0, 10);
  await page.goto(`/training/?view=${encodeURIComponent("<img src=x onerror=window.__pwn=1>")}&date=${later}`);
  await expect(page.locator('[data-views] [data-value="month"]')).toHaveClass(/is-active/);
  await expect(page.locator('[data-views] [data-value="all"]')).toHaveCount(0);
  await expect(page.locator("[data-stats] img")).toHaveCount(0);
  expect(await page.evaluate(() => window.__pwn)).toBeUndefined();
  expect(problems).toEqual([]);
});

test("training uses elapsed time for duration and pace, with moving time only as context", async ({ page }) => {
  await page.goto("/training/");
  const run = page.locator('[data-sessions] [data-activity="910000"]');
  await expect(run).toContainText("5.2 km · 0:35:00 · 6:44 /km");
  await run.click();
  const stats = page.locator("[data-activity-dialog] .pf-stat");
  await expect(stats.first().locator("strong")).toHaveText("0:35:00");
  await expect(stats.first().locator("small")).toHaveText("Moving 0:33:20");
  await expect(stats.nth(1)).toContainText("6:44 /km");
});

test("a session opens in a dialog with its description, likes, lazy photos and the Garmin link", async ({ page, problems }) => {
  let photoRequests = 0;
  await page.route(recent[0].photos[0].url, (route) => {
    photoRequests++;
    return route.fulfill({ path: "site/img/2016-10-15-gherkin-tests.png", contentType: "image/png" });
  });
  const photoIndexRequests = [];
  page.on("request", (req) => { if (req.url().endsWith("/training/photos.json")) photoIndexRequests.push(req.url()); });
  await page.goto("/training/");
  const data = await platformData(page);
  const embedded = data.activities.find((a) => a.photo_count);
  expect(embedded.photos).toBeUndefined();
  const withPhotos = { ...recent.find((a) => a.id === embedded.id), likes: embedded.likes };
  await expect(page.locator(`[data-activity="${withPhotos.id}"] [title="Photos"]`)).toHaveText(String(withPhotos.photos.length));
  await expect(page.locator("[data-activity-dialog] img")).toHaveCount(0);
  expect(photoRequests).toBe(0);
  expect(photoIndexRequests).toHaveLength(0);

  await page.goto(`/training/?activity=${withPhotos.id}`);
  const dialog = page.locator("[data-activity-dialog]");
  await expect(dialog).toBeVisible();
  await expect(dialog.locator(".pf-stat", { hasText: "Likes" })).toContainText(String(withPhotos.likes));
  await expect(dialog).toContainText("Synthetic session notes");
  await expect(dialog.locator(".pf-photos img")).toHaveCount(withPhotos.photos.length);
  await expect.poll(() => photoRequests).toBeGreaterThan(0);
  expect(photoIndexRequests).toHaveLength(1);
  await expect(dialog.getByRole("link", { name: "Open on Garmin Connect" })).toHaveAttribute("href", withPhotos.url);
  const photo = dialog.locator(".pf-photos a").first();
  await photo.click();
  const viewer = page.locator("#spotlight");
  await expect(viewer).toBeVisible();
  await expect(viewer.locator("img").first()).toHaveAttribute("src", withPhotos.photos[0].url);
  expect(page.context().pages()).toHaveLength(1);
  await viewer.locator(".spl-close").click();
  await expect(photo).toBeFocused();
  await expect(dialog).toBeVisible();
  await expect(page).toHaveURL(new RegExp(`activity=${withPhotos.id}`));
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(page).not.toHaveURL(/activity=/);

  await sessions(page).first().click();
  await expect(dialog).toBeVisible();
  await expect(page).toHaveURL(/activity=\d+/);
  expect(problems).toEqual([]);
});

test("a stable session link opens Garmin and shows sets copied into the Garmin description", async ({ page, problems }) => {
  const photo = recent[17].photos[0].url;
  await page.route(photo, route => route.fulfill({ path: "site/img_running/frontpage.jpg", contentType: "image/jpeg" }));
  await page.goto("/training/?activity=910017");
  const dialog = page.locator("[data-activity-dialog]");
  await expect(dialog.getByRole("link", { name: "Open on Garmin Connect" })).toHaveAttribute("href", recent[17].url);
  await expect(dialog).toContainText("40 kg × 3 reps");
  await expect(dialog.locator("[data-session-photo]")).toHaveAttribute("href", photo);
  await expect.poll(() => dialog.locator("[data-session-photo] img").evaluate(img => img.naturalWidth)).toBeGreaterThan(0);
  await expect(dialog.locator(".pf-lift")).toHaveCount(2);
  await expect(dialog.locator(".pf-lift").last()).toContainText("500 m · 120 s");
  await dialog.getByText("Original description").click();
  await expect(dialog.locator(".pf-activity-text")).toContainText("Logged with hevyapp.com");
  await expect(dialog.getByRole("link", { name: /^Open on / })).toHaveCount(1);
  expect(problems).toEqual([]);
});

test("a Garmin strength session without Hevy shows notes without fetching or inventing sets", async ({ page, problems }) => {
  const requests = [];
  page.on("request", request => {
    if (request.url().includes("/training/strength/2026-12.json")) requests.push(request.url());
  });
  await page.goto("/training/?view=week&date=2026-12-03&activity=910009");
  const dialog = page.locator("[data-activity-dialog]");
  await expect(dialog.locator(".pf-activity-text")).toContainText("Plan for next week");
  await expect(dialog.locator(".pf-lift")).toHaveCount(0);
  expect(requests).toEqual([]);
  expect(problems).toEqual([]);
});

test("ignores a non-numeric activity in the URL", async ({ page, problems }) => {
  await page.goto("/training/?activity=<img>");
  await expect(page.locator("[data-activity-dialog]")).toBeHidden();
  expect(problems).toEqual([]);
});

test("the first click on a preloaded strength session opens with sets already in the dialog", async ({ page }) => {
  const months = [];
  page.on("request", req => {
    const path = new URL(req.url()).pathname;
    if (/^\/training\/strength\/\d{4}-\d{2}\.json$/.test(path)) months.push(path);
  });
  await page.goto("/training/", { waitUntil: "networkidle" });
  expect(months).toEqual(["/training/strength/2026-12.json"]);
  const firstFrame = await page.locator(`[data-activity="${recent[5].id}"]`).evaluate(button => {
    button.click();
    const dialog = document.querySelector("[data-activity-dialog]");
    return [dialog.open, dialog.querySelector(".pf-lift h3")?.textContent, dialog.querySelector("[data-session-footer]").hidden];
  });
  expect(firstFrame).toEqual([true, "Bench Press", false]);
  expect(months).toHaveLength(1);
});

test("Hevy sets open from All and archived activities retain their structured details", async ({ page, problems }) => {
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  await page.route("**/training/strength/2026-12.json", async route => { await gate; await route.fallback(); });
  await page.goto("/training/");
  await page.locator(`[data-activity="${recent[1].id}"]`).click();
  const dialog = page.locator("[data-activity-dialog]");
  await expect(dialog.getByRole("status")).toHaveText("Loading exercises…");
  await expect(dialog).not.toContainText("Morning notes");
  const photo = dialog.locator(".pf-photos img");
  await expect(photo).toHaveCount(1);
  await expect(photo).toBeInViewport();
  await expect(dialog.getByRole("link", { name: "Open on Garmin Connect" })).toBeVisible();
  release();
  await expect(dialog.getByRole("heading", { name: "Custom carry" })).toBeVisible();
  await expect(dialog.locator(".pf-photos ~ [data-description] .pf-lift")).toHaveCount(1);
  await expect(photo.locator("..")).toHaveAttribute("href", recent[1].photos[0].url);
  await expect(dialog.getByRole("listitem").first().locator("strong")).toHaveText("20 kg · 40 m");
  await expect(dialog.locator(".pf-lift header small")).toHaveText("2 sets");
  await expect(dialog).toContainText("Set 2: new format (unrecognized format)");
  await expect(dialog.locator(".pf-stat")).toHaveCount(2);
  await dialog.getByText("Original description").click();
  await expect(dialog.locator("details p")).toContainText("Next time: 60m");
  await page.goto(`/training/?activity=${archive[1].id}`);
  await expect(dialog.getByRole("heading", { name: "Bench Press" })).toBeVisible();
  await expect(dialog.getByRole("listitem").locator("strong")).toHaveText("30 kg × 4 reps");
  await expect(dialog.getByRole("listitem").locator(".pf-tag")).toHaveText("warm-up");
  expect(problems).toEqual([]);
});

test("a failed gallery leaves the Hevy sets available and retries on reopen", async ({ page }) => {
  await page.route("**/training/photos.json", route => route.abort(), { times: 1 });
  await page.goto(`/training/?activity=${recent[1].id}`);
  const dialog = page.locator("[data-activity-dialog]");
  await expect(dialog).toContainText("Photos unavailable");
  await expect(dialog.locator(".pf-lift h3")).toHaveText("Custom carry");
  await dialog.locator("[data-close]").click();
  await page.locator(`[data-activity="${recent[1].id}"]`).click();
  await expect(dialog.locator("[data-session-photo]")).toHaveAttribute("href", recent[1].photos[0].url);
});

test("stale strength data never replaces the original notes", async ({ page }) => {
  await page.route("**/training/strength/*.json", route => route.fulfill({ json: {
    [recent[1].id]: { digest: "old", workout: { status: "parsed", exercises: [] } }
  } }));
  await page.goto(`/training/?activity=${recent[1].id}`);
  const dialog = page.locator("[data-activity-dialog]");
  await expect(dialog).toContainText("Exercise details unavailable");
  await expect(dialog.getByRole("link", { name: "Open on Garmin Connect" })).toBeVisible();
  await expect(dialog).toContainText("Morning notes");
  await expect(dialog).toContainText("Next time: 60m");
});

test("old activity links resolve to one archived session without adding sessions to the totals", async ({ page, problems }) => {
  for (const id of ["810001", "810002", "810003", "810004", "810005"]) {
    await page.goto(`/training/?activity=${id}`);
    await expect(page.locator("[data-activity-dialog] h2")).toHaveText("Synthetic test session 920016");
    await expect(page).toHaveURL(/activity=920016$/);
  }
  await page.goto("/training/?view=year&date=2025-01-01&activity=920012");
  await expect(page.locator("[data-activity-dialog] h2")).toHaveText("Synthetic test session 920012");
  await expect(page.locator("[data-summary]")).toHaveText(`${archive.length} sessions`);
  expect(problems).toEqual([]);
});

test("loads history only on demand and drills into the first month and week", async ({ page, problems }) => {
  const old = archive[archive.length - 1];
  const requests = [];
  page.on("request", req => {
    const path = new URL(req.url()).pathname;
    if (path.startsWith("/training/history/")) requests.push(path.split("/").pop());
  });
  await page.goto("/");
  expect((await platformData(page)).activities[0]).not.toHaveProperty("name");
  await page.goto("/races/");
  expect((await platformData(page)).activities).toHaveLength(0);
  await page.goto("/training/");
  await expect(sessions(page).first()).toBeVisible();
  expect(requests).toEqual([]);
  await page.locator('[data-years] [data-year="2025"]').click();
  await expect(page).toHaveURL(/view=year&date=2025-12-31/);
  await expect(page.locator('[data-years] [data-year="2025"]')).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator("[data-stepper]")).toBeHidden();
  await expect(page.locator("[data-volume-title]")).toHaveText("Time per week");
  await expect(page.locator("[data-volume] .pf-bar")).toHaveCount(53);
  await page.locator("[data-volume] .pf-bar").first().focus();
  await expect(page.locator("[data-volume] .pf-tip")).toContainText("Week 1 · 2 h 55 min");
  await expect(sessions(page)).toHaveCount(12);
  await expect(sessions(page).first()).toHaveAttribute("data-activity", archive[0].id);
  await page.getByRole("link", { name: "Page 2" }).click();
  await expect(sessions(page)).toHaveCount(Math.min(12, archive.length - 12));
  expect(requests.slice().sort()).toEqual(["2025-01.json", "2025-02.json"]);
  await page.locator("[data-volume] .pf-bar").first().click();
  await expect(page).toHaveURL(/view=week&date=2025-01-01/);
  await expect(page.locator('[data-step="-1"]')).toBeDisabled();
  await page.locator('[data-views] [data-value="month"]').click();
  await expect(page.locator("[data-range-label]")).toHaveText("January 2025");
  await expect(page.locator('[data-step="-1"]')).toBeDisabled();
  await page.locator('[data-step="1"]').click();
  await expect(page.locator("[data-range-label]")).toHaveText("February 2025");
  await page.locator('[data-step="-1"]').click();
  await expect(page.locator("[data-range-label]")).toHaveText("January 2025");
  const january = archive.filter(a => a.date.startsWith("2025-01")).length;
  await expect(sessions(page)).toHaveCount(Math.min(12, january));
  await page.locator('[data-day="2025-01-01"]').click();
  await expect(page).toHaveURL(/view=week&date=2025-01-01/);
  await expect(page.locator('[data-step="-1"]')).toBeDisabled();
  await page.locator(`[data-sessions] [data-activity="${old.id}"]`).click();
  await expect(page.locator("[data-activity-dialog] h2")).toHaveText(old.name);
  expect(requests).toHaveLength(2);
  await page.goto(`/training/?activity=${old.id}`);
  await expect(page.locator("[data-activity-dialog] h2")).toHaveText(old.name);
  expect(requests.slice(2)).toEqual(["index.json", "2025-01.json"]);
  await expect(page.locator("[data-activity-dialog] [data-session-photo]")).toHaveAttribute("href", old.photos[0].url);
  await expect(page.locator("[data-activity-dialog] [data-session-photo] img")).toHaveAttribute("src", old.photos[0].thumb);
  expect(problems).toEqual([]);
});

test("photos arriving late keep keyboard focus in the session dialog", async ({ page, problems }) => {
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  await page.route("**/training/photos.json", async (route) => { await gate; await route.fallback(); });
  const withPhotos = recent.find((a) => a.photos);
  await page.goto(`/training/?activity=${withPhotos.id}`);
  const dialog = page.locator("[data-activity-dialog]");
  const garmin = dialog.getByRole("link", { name: "Open on Garmin Connect" });
  await expect(garmin).toBeVisible();
  await expect(dialog.locator(".pf-photos")).toHaveCount(0);
  await garmin.focus();
  release();
  await expect(dialog.locator(".pf-photos img")).toHaveCount(withPhotos.photos.length);
  await expect(garmin).toBeFocused();
  expect(problems).toEqual([]);
});

test("historical fetch failures can be retried without losing the selected range", async ({ page, problems }) => {
  let requests = 0;
  await page.route("**/training/history/2025-01.json", route => ++requests === 1 ? route.abort() : route.fulfill({ json: [] }));
  await page.goto("/training/?view=month&date=2025-01-03");
  await expect(page.locator("[data-training-results]")).toBeHidden();
  await page.getByRole("button", { name: "Retry" }).click();
  await expect(page.locator("[data-range-label]")).toHaveText("January 2025");
  await expect(page.locator("[data-summary]")).toHaveText("0 sessions");
  expect(requests).toBe(2);
  expect(problems).toEqual([]);
});

test("minor sports fold into Other, and the chart switches between time and distance", async ({ page, problems }) => {
  await page.goto("/training/?view=year");
  const sports = page.locator("[data-sports] .pf-pill");
  await expect(sports).toHaveText(["All", "Conditioning (HYROX)", "Running", "Strength", "Ride", "Other"]);
  await expect(page.locator("[data-sport-split] .pf-legend li").last()).toContainText("Other");
  await page.locator('[data-sports] [data-value="Other"]').click();
  await expect(page).toHaveURL(/sport=Other/);
  await expect(page.locator("[data-sport-split] .pf-legend strong")).toHaveText([/^Hiking/, /^Walk/]);
  await expect(page.locator("[data-summary]")).toHaveText("2 sessions");
  // A week with a single minor sport still finds it under Other.
  await page.locator('[data-day="2026-11-02"]').click();
  await expect(page).toHaveURL(/view=week&date=2026-11-02&sport=Other/);
  await expect(page.locator("[data-summary]")).toHaveText("1 session");
  await expect(page.locator('[data-sports] [data-value="Other"]')).toHaveAttribute("aria-pressed", "true");

  // Loading older history (with a bigger, history-only sport) does not change what Other holds.
  await page.locator('[data-years] [data-year="2025"]').click();
  await expect(page.locator("[data-sport-split] .pf-legend strong")).toHaveText([/^Swimming/]);
  await page.locator('[data-years] [data-year="2026"]').click();
  await expect(page.locator("[data-summary]")).toHaveText("2 sessions");
  await page.locator("[data-sport-split] .pf-legend a", { hasText: "Walk" }).click();
  await expect(sessions(page)).toHaveCount(1);
  await expect(page.locator('[data-sports] [data-value="Walk"]')).toHaveAttribute("aria-pressed", "true");

  await page.locator('[data-sports] [data-value=""]').click();
  await expect(page.locator("[data-volume-title]")).toHaveText("Time per week");
  await page.locator('[data-metric] [data-value="distance"]').click();
  await expect(page.locator("[data-volume-title]")).toHaveText("Distance per week");
  await expect(page).toHaveURL(/metric=distance/);
  await page.locator("[data-volume] .pf-bar").last().focus();
  await expect(page.locator("[data-volume] .pf-tip")).toContainText(" km");
  await page.locator("[data-sport-split] .pf-legend a", { hasText: "Running" }).click();
  await expect(page).toHaveURL(/sport=Running.*metric=distance/);
  await page.locator('[data-views] [data-value="month"]').click();
  await expect(page.locator("[data-volume-title]")).toHaveText("Distance per day");
  await page.locator('[data-sports] [data-value="Strength"]').click();
  await expect(page.locator("[data-volume-title]")).toHaveText("Time per day");
  await expect(page.locator("[data-metric]")).toBeHidden();
  await expect(page).not.toHaveURL(/metric=distance/);
  await page.goto("/training/?view=year&sport=Strength&metric=distance");
  await expect(page.locator("[data-volume-title]")).toHaveText("Time per week");
  await expect(page).not.toHaveURL(/metric=distance/);
  await page.locator("[data-volume] .pf-bar").last().focus();
  await expect(page.locator("[data-volume] .pf-tip")).toContainText("sessions");
  await expect(page.locator("[data-volume] .pf-tip")).not.toContainText("km");
  await page.locator('[data-sports] [data-value="Running"]').click();
  await expect(page.locator('[data-metric] [data-value="distance"]')).toBeVisible();
  expect(problems).toEqual([]);
});
