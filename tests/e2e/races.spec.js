const { test, expect, platformData } = require("./fixtures");
const { useStravaFixture } = require("./strava-fixture");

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
  // The report's official time wins; the Strava recording stays visible next to it.
  await expect(detail.locator(".pf-stat").filter({ hasText: "Time" }).first()).toContainText("18:11:00");
  await expect(detail.locator(".pf-stat").filter({ hasText: "Time" }).first()).toContainText("Strava 18:16:09");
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

test("the profile, draggable route marker and GPX use the same recorded points", async ({ page, problems }) => {
  const key = "2025-synthetic";
  await useStravaFixture(page);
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
  await useStravaFixture(page);
  const requests = [];
  page.on("request", req => { if (req.url().includes("/training/history/")) requests.push(req.url()); });
  await page.goto("/races/?story#2026-strava-trail-marathon");
  const detail = page.locator("[data-detail]");
  await expect(detail).toContainText("A very muddy finish!");
  await expect(detail).toContainText("Strava elapsed");
  await expect(detail).toContainText("N/A");
  await page.locator('[data-list] [data-key="2025-synthetic"]').click();
  await expect(detail).toContainText("What a finish!");
  await expect(detail.getByRole("link", { name: "Race report" })).toHaveCount(1);
  expect(requests).toEqual([]);
  await page.locator('[data-list] [data-key="2025-strava-only-trail-race"]').click();
  await expect(detail).toContainText("My first trail! <b>Wow</b>");
  await expect(detail.locator(".pf-stat").first()).toHaveText("Official time1:01:10Strava 1:02:03");
  await expect(detail.locator(".pf-stat").nth(1)).toContainText("#160 / 475");
  await expect(detail).toContainText("709 starters");
  await expect(detail.locator('a[href="https://example.org/results?id=1&race=2"]')).toBeVisible();
  await expect(detail).not.toContainText("Not for publication");
  await expect(detail.locator(".pf-photos img")).toHaveCount(25);
  await expect(detail.locator(".pf-photos img").last()).toHaveAttribute("data-src", /id=24$/);
  await expect(detail.getByRole("heading", { name: /Impressions/ })).toBeVisible();
  await expect(detail.locator(".pf-panel:has(.pf-photos) ~ .pf-detail-grid [data-route-panel]")).toBeVisible();
  await detail.locator("[data-compare-toggle]").click();
  await expect(detail).toContainText("My first trail!");
  expect(requests).toHaveLength(1);
  expect(problems).toEqual([]);
});

test("a footnoted Strava placing keeps its aside and spaced result links work", async ({ page, problems }) => {
  await useStravaFixture(page);
  await page.route("**/training/history/2025-10.json", route => route.fulfill({ json: [{
    public: true, url: "https://www.strava.com/activities/980002",
    description: "Result*: 19/34 (Bo does not agree 😂)\n\n*\nhttps : // www .sportstiming .dk/event/13784/results?round=75915"
  }] }));
  await page.goto("/races/?placing#2025-strava-only-trail-race");
  const detail = page.locator("[data-detail]");
  await expect(detail.locator(".pf-stat").nth(1)).toContainText("#19 / 34");
  await expect(detail).toContainText("From Strava notes");
  await expect(detail).toContainText("(Bo does not agree 😂)");
  await expect(detail).toContainText("Strava elapsed");
  await expect(detail.locator('a[href="https://www.sportstiming.dk/event/13784/results?round=75915"]')).toBeVisible();
  expect(problems).toEqual([]);
});

test("Strava races are listed with or without a race report", async ({ page, problems }) => {
  await useStravaFixture(page);
  await page.goto("/races/?strava#2025-strava-only-trail-race");
  const detail = page.locator("[data-detail]");
  await expect(detail.locator("h2")).toHaveText("Strava only trail race");
  await expect(detail).toContainText("1:02:03");
  await expect(detail.getByRole("link", { name: "Race report" })).toHaveCount(0);
  await expect(detail.locator(".pf-photos img")).toHaveCount(25);
  await page.goto("/races/?report#2025-synthetic");
  await expect(detail.locator("h2")).toHaveText("Synthetic race");
  await expect(detail.getByRole("link", { name: "Race report" })).toHaveCount(1);
  // Photos and race types come from Strava only, never from the report.
  const races = (await platformData(page)).races;
  expect(races.find((r) => r.title === "Synthetic race").photos).toEqual([]);
  expect(races.find((r) => r.title === "Strava only trail race").photos).toHaveLength(1);
  expect(races.find((r) => r.title === "Strava only trail race").tags).toContain("trailrunning");
  // GPS puts trail marathons a little over 43 km: neither a road marathon nor an ultra.
  expect(races.find((r) => r.title === "Strava trail marathon").tags).toEqual(["race", "running", "trailrunning"]);
  // A report without a Strava race flag adds no race.
  const titles = (await platformData(page)).races.map((r) => r.title);
  expect(titles.sort()).toEqual(["Strava only trail race", "Strava trail marathon", "Synthetic race"]);
  expect(problems).toEqual([]);
});

test("the public GPX remains downloadable without Leaflet or recorded distances", async ({ page, problems }) => {
  await useStravaFixture(page);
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
  await useStravaFixture(page);
  await page.goto("/races/");
  const map = page.locator("[data-overview-map]");
  // Leaflet temporarily keeps both the outgoing and incoming cluster during fitBounds.
  const cluster = map.locator(".leaflet-map-pane:not(.leaflet-zoom-anim):not(.leaflet-cluster-anim) .pf-cluster");
  await expect(cluster).toHaveText("2");
  await cluster.click();
  await expect(map.locator('.pf-marker[title="Strava only trail race"]')).toBeVisible();
  await expect(map.locator('.pf-marker[title="Strava trail marathon"]')).toBeVisible();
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
  expect(photos.every((p) => /^https:\/\/[a-z0-9]+\.cloudfront\.net\//.test(p.thumb) && /^https:\/\//.test(p.url))).toBe(true);
  expect(problems).toEqual([]);
});

test("a race report links to its race on the races page", async ({ page, problems }) => {
  await page.goto("/blog/running/2025/09/16/race_mors_100_miles.html");
  await page.locator("[data-race-link]").click();
  await expect(page.locator("[data-detail] h2")).toHaveText("Mors 100 Miles - 2025");
  expect(problems).toEqual([]);
});
