const { test, expect, platformData } = require("./fixtures");
const { useGarminFixture } = require("./garmin-fixture");

const list = (page) => page.locator("[data-list] .pf-item");

test.beforeEach(async ({ page }) => {
  await page.goto("/races/");
  await expect(list(page).first()).toBeVisible();
});

test("lists every race and shows them clustered on the overview map", async ({ page, problems }) => {
  const data = await platformData(page);
  expect(data.races.filter(r => r.trackUrl).every(r => !r.route)).toBe(true);
  await expect(list(page)).toHaveCount(data.races.length);
  await expect(page.locator("[data-summary]")).toHaveText(`${data.races.length} races`);
  const overview = page.locator("[data-overview-map]");
  await expect(overview.locator(".pf-cluster, .pf-marker").first()).toBeVisible();
  // No route lines on the overview: routes belong to the race's own map.
  await expect(overview.locator("path.leaflet-interactive")).toHaveCount(0);
  expect(problems).toEqual([]);
});

test("long race titles wrap without scrolling the list sideways", async ({ page }) => {
  const listEl = page.locator("[data-list]");
  expect(await listEl.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0);
  const overflowing = await listEl.locator(".pf-item").evaluateAll((items) =>
    items.filter((i) => i.scrollWidth > i.clientWidth || i.getBoundingClientRect().right > i.parentElement.getBoundingClientRect().right + 1).length);
  expect(overflowing).toBe(0);
});

test("offscreen race covers load when the list scrolls to them", async ({ page }) => {
  const last = page.locator("[data-list] img").last();
  expect(await last.getAttribute("src")).toBeNull();
  await last.scrollIntoViewIfNeeded();
  await expect.poll(() => last.evaluate(img => img.naturalWidth)).toBeGreaterThan(0);
});

test("year, type, search and country filters narrow list and stats", async ({ page, problems }) => {
  const data = await platformData(page);
  const year = data.races[0].date.slice(0, 4);
  await page.locator(`[data-years] [data-value="${year}"]`).click();
  await expect(list(page)).toHaveCount(data.races.filter((r) => r.date.startsWith(year)).length);
  await expect(page.locator("[data-stats] .pf-stat").first()).toContainText(String(data.races.filter((r) => r.date.startsWith(year)).length));

  await page.locator('[data-years] [data-value=""]').click();
  await page.locator('[data-types] [data-value="ultra"]').click();
  const ultras = await list(page).count();
  expect(ultras).toBeGreaterThan(0);
  expect(ultras).toBeLessThan(data.races.length);

  await page.locator('[data-types] [data-value=""]').click();
  await page.locator('[data-f="search"]').fill("mors");
  await expect(list(page)).toHaveCount(data.races.filter((r) => /mors/i.test(r.title + r.location)).length);

  await page.locator('[data-f="search"]').fill("");
  await page.locator('[data-f="country"]').selectOption("Sweden");
  await expect(list(page)).toHaveCount(data.races.filter((r) => r.country === "Sweden").length);
  expect(problems).toEqual([]);
});

test("selecting a race shows its details, location and photos without requiring GPS", async ({ page, problems }) => {
  const item = page.locator('[data-list] .pf-item[data-key="2025-race_mors_100_miles"]');
  await item.click();
  await expect(item).toHaveClass(/is-active/);
  await expect(page).toHaveURL(/#2025-race_mors_100_miles$/);
  const detail = page.locator("[data-detail]");
  await expect(detail.locator("h2")).toHaveText("Mors 100 Miles - 2025");
  await expect(detail.locator("[data-route-map]")).toBeVisible();
  await expect(detail.locator("iframe")).toHaveCount(0);
  await expect(detail.locator(".pf-photos img").first()).toBeVisible();
  expect(problems).toEqual([]);
});

test("deep link opens a race and editions can be compared", async ({ page, problems }) => {
  await page.goto("/races/#2025-race_mors_100_miles");
  const detail = page.locator("[data-detail]");
  await expect(detail.locator("h2")).toHaveText("Mors 100 Miles - 2025");
  await expect(detail.locator(".pf-eds li")).toHaveCount(2);
  await detail.locator("[data-compare-edition]").click();
  const table = detail.locator("[data-compare] table");
  await expect(table.locator("thead")).toContainText("Mors 100 Miles - 2026");
  await expect(table.locator("tbody tr")).toHaveCount(6);
  await expect(table.getByRole("row", { name: /Time 18:11:00 17:47:18/ })).toHaveClass("pf-win-b");
  // The report's official time wins; the recorded elapsed time stays visible next to it.
  await expect(detail.locator(".pf-stat").filter({ hasText: "Time" }).first()).toContainText("18:11:00");
  const race = (await platformData(page)).races.find(r => r.slug === "race_mors_100_miles" && r.date.startsWith("2025"));
  await expect(detail.locator(".pf-stat").filter({ hasText: "Time" }).first()).toContainText(
    race.source === "garmin" ? "Recorded 18:16:10" : "Recorded 18:16:09");
  expect(problems).toEqual([]);
});

test("races without a report still link to their other editions", async ({ page }) => {
  await page.goto("/races/#2024-kullamannen-by-utmb-2024");
  const detail = page.locator("[data-detail]");
  await expect(detail.locator("h2")).toContainText("Kullamannen by UTMB 2024");
  await expect(detail.locator(".pf-eds li")).toHaveCount(2);
  await expect(detail.locator(".pf-eds")).toContainText("2025172.7 km");
});

test("races outside a shared series are not editions", async ({ page }) => {
  await page.goto("/races/#2026-race_kullamannen_by_utmb_50k");
  const detail = page.locator("[data-detail]");
  await expect(detail.locator("h2")).toContainText("Kullamannen");
  await expect(detail.locator("[data-compare-edition]")).toHaveCount(0);
  await expect(detail).toContainText("First edition I have run");
});

test("backyard editions reward time on course and keep comparison above photos", async ({ page }) => {
  await page.goto("/races/#2026-race_wayout_backyard_ultra");
  await page.locator("[data-compare-edition]").click();
  await expect(page.getByRole("row", { name: "Time on course 21:00:00 20:00:00" })).toHaveClass("pf-win-a");
  await expect(page.locator(".pf-actions + [data-compare] + .pf-panel .pf-photos")).toBeVisible();
});

test("the race and its report use the exact Garmin activity, not the site ID", async ({ page, problems }) => {
  await useGarminFixture(page);
  await page.goto("/races/?garmin#2025-synthetic");
  const detail = page.locator("[data-detail]");
  const url = "https://connect.garmin.com/modern/activity/871235";
  await expect(detail.getByRole("link", { name: "Garmin Connect" })).toHaveAttribute("href", url);
  const report = await detail.getByRole("link", { name: "Race report" }).getAttribute("href");
  await page.goto(report + ".html");
  await expect(page.getByRole("link", { name: "Garmin Connect" })).toHaveAttribute("href", url);
  await expect(page.locator('a.result-badge[href*="/activity/"]')).toHaveCount(1);
  await page.goto("/blog/running/2025/10/11/report-only.html");
  await expect(page.locator("a.result-badge")).toHaveCount(0);
  expect(problems).toEqual([]);
});

test("the profile, draggable route marker and GPX use the same recorded points", async ({ page, problems }) => {
  const key = "2025-synthetic";
  await useGarminFixture(page);
  await page.goto(`/races/?synthetic#${key}`);
  await expect(page.locator("[data-route-map] path.pf-route")).toHaveCount(1);
  const profile = page.locator("svg:has([data-profile-dot])");
  await profile.scrollIntoViewIfNeeded();
  await profile.click();
  const readout = page.locator("[data-track-readout]");
  await expect(readout).toContainText("1.20 km · 0:10:00 elapsed · 9 m elevation · ≈ 4 m climbed");
  await expect(readout).toContainText("10:10:00");
  await expect(page.locator("[data-profile-dot]")).toHaveAttribute("cx", "150");
  await page.getByRole("slider").press("End");
  await expect(readout).toContainText("7 m elevation · ≈ 4 m climbed");
  const marker = page.locator(".pf-track-dot"), start = page.locator(".pf-route__start");
  await marker.dragTo(start);
  await expect(readout).toContainText("5 m elevation · ≈ 0 m climbed");
  await expect(page.locator("[data-profile-dot]")).toHaveAttribute("cx", "0");
  const pending = page.waitForEvent("download");
  await page.getByRole("button", { name: "Download GPX" }).click();
  const file = await pending;
  expect(file.suggestedFilename()).toBe(key + ".gpx");
  const xml = require("node:fs").readFileSync(await file.path(), "utf8");
  expect(xml.match(/<trkpt /g)).toHaveLength(3);
  expect(xml).toContain("<ele>7</ele><time>2025-09-06T08:20:00.000Z</time>");
  expect(problems).toEqual([]);
});

test("race stories load only the selected archive and prefer a written report", async ({ page, problems }) => {
  await useGarminFixture(page);
  const requests = [];
  page.on("request", req => { if (req.url().includes("/training/history/")) requests.push(req.url()); });
  await page.goto("/races/?story#2026-garmin-trail-marathon");
  const detail = page.locator("[data-detail]");
  await expect(detail).toContainText("A very muddy finish!");
  await expect(detail).toContainText("Elapsed time");
  await expect(detail).toContainText("N/A");
  await page.locator('[data-list] [data-key="2025-synthetic"]').click();
  await expect(detail).toContainText("What a finish!");
  await expect(detail.getByRole("link", { name: "Race report" })).toHaveCount(1);
  expect(requests).toEqual([]);
  await page.locator('[data-list] [data-key="2025-garmin-only-trail-race"]').click();
  await expect(detail).toContainText("My first trail! <b>Wow</b>");
  await expect(detail.locator(".pf-stat").first()).toHaveText("Official time1:01:10Recorded 1:02:03");
  await expect(detail.locator(".pf-stat").nth(1)).toContainText("#160 / 475");
  await expect(detail).toContainText("709 starters");
  await expect(detail.locator('a[href="https://example.org/results?id=1&race=2"]')).toBeVisible();
  await expect(detail).not.toContainText("Not for publication");
  await expect(detail.locator(".pf-photos img")).toHaveCount(25);
  await expect(detail.locator(".pf-photos img").last()).toHaveAttribute("data-src", /\/980002\/0{30}18\.webp$/);
  await expect(detail.getByRole("heading", { name: /Impressions/ })).toBeVisible();
  await expect(detail.locator(".pf-panel:has(.pf-photos) ~ .pf-detail-grid [data-route-panel]")).toBeVisible();
  await detail.locator("[data-compare-toggle]").click();
  await expect(detail).toContainText("My first trail!");
  expect(requests).toHaveLength(1);
  expect(problems).toEqual([]);
});

test("a footnoted Garmin placing keeps its aside and spaced result links work", async ({ page, problems }) => {
  await useGarminFixture(page);
  await page.route("**/training/history/2025-10.json", route => route.fulfill({ json: [{
    public: true, id: "980002", url: "https://connect.garmin.com/modern/activity/1980002",
    description: "Result*: 19/34 (Bo does not agree 😂)\n\n*\nhttps : // www .sportstiming .dk/event/13784/results?round=75915"
  }] }));
  await page.goto("/races/?placing#2025-garmin-only-trail-race");
  const detail = page.locator("[data-detail]");
  await expect(detail.locator(".pf-stat").nth(1)).toContainText("#19 / 34");
  await expect(detail).toContainText("From activity notes");
  await expect(detail).toContainText("(Bo does not agree 😂)");
  await expect(detail).toContainText("Elapsed time");
  await expect(detail.locator('a[href="https://www.sportstiming.dk/event/13784/results?round=75915"]')).toBeVisible();
  expect(problems).toEqual([]);
});

test("Garmin races are listed with or without a race report", async ({ page, problems }) => {
  await useGarminFixture(page);
  await page.goto("/races/?garmin#2025-garmin-only-trail-race");
  const detail = page.locator("[data-detail]");
  await expect(detail.locator("h2")).toHaveText("Garmin only trail race");
  await expect(detail).toContainText("1:02:03");
  await expect(detail.getByRole("link", { name: "Race report" })).toHaveCount(0);
  await expect(detail.locator(".pf-photos img")).toHaveCount(25);
  await page.goto("/races/?report#2025-synthetic");
  await expect(detail.locator("h2")).toHaveText("Synthetic race");
  await expect(detail.getByRole("link", { name: "Race report" })).toHaveCount(1);
  // Photos and race types come from Garmin only, never from the report.
  const races = (await platformData(page)).races;
  expect(races.find((r) => r.title === "Synthetic race").photos).toEqual([]);
  expect(races.find((r) => r.title === "Garmin only trail race").photos).toHaveLength(1);
  expect(races.find((r) => r.title === "Garmin only trail race").tags).toContain("trailrunning");
  // GPS puts trail marathons a little over 43 km: neither a road marathon nor an ultra.
  expect(races.find((r) => r.title === "Garmin trail marathon").tags).toEqual(["race", "running", "trailrunning"]);
  // A report without a Garmin race flag adds no race.
  const titles = (await platformData(page)).races.map((r) => r.title);
  expect(titles.sort()).toEqual(["Garmin only trail race", "Garmin trail marathon", "Synthetic race", "Tagged race", "Tagged report race"]);
  expect(problems).toEqual([]);
});

test("a Garmin recording gap stays separate in the map and downloaded GPX", async ({ page, problems }) => {
  await useGarminFixture(page);
  await page.route("**/assets/race-tracks/980001.json", route => route.fulfill({ json: {
    points: [[55, 10, null, 0, 0], [55.01, 10, null, 1, 100], [55.1, 10, null, 50, 300], [55.11, 10, null, 51, 400]],
    breaks: [2]
  } }));
  await page.goto("/races/?gap#2025-synthetic");
  await expect(page.locator("[data-route-map] path.pf-route")).toHaveCount(2);
  await page.getByRole("slider").press("End");
  await expect(page.locator("[data-track-readout]")).toContainText("2.22 km");
  const pending = page.waitForEvent("download");
  await page.getByRole("button", { name: "Download GPX" }).click();
  const xml = require("node:fs").readFileSync(await (await pending).path(), "utf8");
  expect(xml.match(/<trkseg>/g)).toHaveLength(2);
  expect(xml.match(/<trkpt /g)).toHaveLength(4);
  expect(problems).toEqual([]);
});

test("the public GPX remains downloadable without Leaflet or recorded distances", async ({ page, problems }) => {
  await useGarminFixture(page);
  await page.route(/unpkg\.com\/leaflet[^/]*\/dist\/[^/]*\.js$/, route => route.abort());
  await page.route("**/assets/race-tracks/980001.json", route => route.fulfill({ json: {
    points: [[55, 10, null, null, null], [55.01, 10, null, null, null]]
  } }));
  await page.goto("/races/?no-tiles#2025-synthetic");
  await expect(page.locator("[data-overview-map]")).toContainText("Map unavailable");
  const file = page.waitForEvent("download");
  await page.getByRole("button", { name: "Download GPX" }).click();
  expect((await file).suggestedFilename()).toBe("2025-synthetic.gpx");
  expect(problems).toEqual([]);
});

test("clicking a map marker selects that race", async ({ page, problems }) => {
  await page.locator('[data-f="search"]').fill("mozart");
  await page.locator("[data-overview-map] .pf-marker").click();
  await expect(page).toHaveURL(/#2025-race_mozart/);
  await expect(page.locator("[data-detail] h2")).toContainText("mozart 100");
  // The site's dark map styles win over Leaflet's defaults.
  await expect(page.locator(".leaflet-popup-content-wrapper")).not.toHaveCSS("background-color", "rgb(255, 255, 255)");
  await expect(page.locator(".leaflet-tile").first()).toHaveCSS("filter", /invert/);
  await page.locator(".leaflet-popup [data-details]").click();
  await expect(page.locator("[data-detail]")).toBeInViewport();
  expect(problems).toEqual([]);
});

test("nearby races cluster and zoom apart", async ({ page, problems }) => {
  await useGarminFixture(page);
  await page.goto("/races/");
  const map = page.locator("[data-overview-map]");
  // Leaflet temporarily keeps both the outgoing and incoming cluster during fitBounds.
  const cluster = map.locator(".leaflet-map-pane:not(.leaflet-zoom-anim):not(.leaflet-cluster-anim) .pf-cluster");
  await expect(cluster).toHaveText("2");
  await cluster.click();
  await expect(map.locator('.pf-marker[title="Garmin only trail race"]')).toBeVisible();
  await expect(map.locator('.pf-marker[title="Garmin trail marathon"]')).toBeVisible();
  expect(problems).toEqual([]);
});

test("year and type in the address preselect the filters", async ({ page, problems }) => {
  const data = await platformData(page);
  const year = data.races[0].date.slice(0, 4);
  await page.goto(`/races/?year=${year}&type=ultra`);
  await expect(page.locator(`[data-years] [data-value="${year}"]`)).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator('[data-types] [data-value="ultra"]')).toHaveAttribute("aria-pressed", "true");
  const count = await list(page).count();
  expect(count).toBeGreaterThan(0);
  expect(count).toBeLessThan(data.races.filter((r) => r.date.startsWith(year)).length + 1);
  expect(problems).toEqual([]);
});

test("each race shows its own photos from its activity", async ({ page, problems }) => {
  const data = await platformData(page);
  const photos = data.races.flatMap((r) => r.photos);
  expect(photos.length).toBeGreaterThan(0);
  expect(new Set(photos.map((p) => p.url)).size).toBe(photos.length);
  for (const race of data.races) {
    for (const photo of race.photos) {
      if (race.source === "garmin") {
        expect(photo.url).toMatch(new RegExp(`^https://moelholm-images\\.pages\\.dev/activities/${race.id}/[a-f0-9]{32}\\.webp$`));
        expect(photo.thumb).toBe(photo.url);
      } else {
        expect(photo.thumb).toMatch(/^https:\/\/[a-z0-9]+\.cloudfront\.net\//);
        expect(photo.url).toMatch(/^https:\/\//);
      }
    }
  }
  expect(problems).toEqual([]);
});

test("a race report links to its race on the races page", async ({ page, problems }) => {
  await page.goto("/blog/running/2025/09/16/race_mors_100_miles.html");
  await page.locator("[data-race-link]").click();
  await expect(page.locator("[data-detail] h2")).toHaveText("Mors 100 Miles - 2025");
  expect(problems).toEqual([]);
});

test("Garmin race tags win over notes and the calendar completes matching races", async ({ page, problems }) => {
  await useGarminFixture(page);
  await page.goto("/races/?tags#2026-tagged-race");
  const detail = page.locator("[data-detail]");
  await expect(detail.locator(".pf-stat").first()).toHaveText("Official time5:01:02Recorded 5:50:00");
  await expect(detail.locator(".pf-stat").nth(1)).toContainText("#3 / 40");
  await expect(detail.locator('a[href="https://results.example.org/tagged"]')).toBeVisible();
  await expect(detail.locator('a[href="https://tagged.example.org"]')).toBeVisible();
  const races = (await platformData(page)).races;
  expect(races.find((r) => r.title === "Synthetic race").website).toBe("https://synthetic.example.org");
  expect(races.find((r) => r.title === "Garmin trail marathon").website).toBe("");
  const report = races.find((r) => r.title === "Tagged report race");
  expect([report.results, report.website, report.position, report.duration, report.distance])
    .toEqual(["https://results.example.org/tag", "https://tag.example.org", "2 of 30", "1h40m00s", 21.1]);

  await page.goto("/race-calendar-2025/");
  const row = (title) => page.locator(".race-row", { hasText: title });
  await expect(row("Synthetic race")).toHaveAttribute("href", "/blog/running/2025/09/06/synthetic");
  await expect(row("Synthetic race").locator(".race-status-completed")).toHaveCount(1);
  await expect(row("Tagged race")).toHaveAttribute("href", "/races/#2026-tagged-race");
  await expect(row("Tagged race").locator(".race-status-completed")).toHaveCount(1);
  await expect(row("Garmin only trail race")).toHaveAttribute("href", "https://maybe.example.org");
  await expect(row("Garmin only trail race").locator(".race-status-maybe")).toHaveCount(1);
  expect(problems).toEqual([]);
});
