const { test, expect, platformData } = require("./fixtures");

const list = (page) => page.locator("[data-list] .pf-item");

test.beforeEach(async ({ page }) => {
  await page.goto("/races/");
  await expect(list(page).first()).toBeVisible();
});

test("lists every race and shows them clustered on the overview map", async ({ page, problems }) => {
  const data = await platformData(page);
  await expect(list(page)).toHaveCount(data.races.length);
  await expect(page.locator("[data-summary]")).toHaveText(`${data.races.length} races`);
  const overview = page.locator("[data-overview-map]");
  await expect(overview.locator(".pf-cluster, .pf-marker").first()).toBeVisible();
  // No route lines on the overview: routes belong to the race's own map.
  await expect(overview.locator("path.leaflet-interactive")).toHaveCount(0);
  expect(problems).toEqual([]);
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

test("selecting a race shows details, route map and elevation profile", async ({ page, problems }) => {
  const item = page.locator('[data-list] .pf-item[data-key="2025-race_mors_100_miles"]');
  await item.click();
  await expect(item).toHaveClass(/is-active/);
  await expect(page).toHaveURL(/#2025-race_mors_100_miles$/);
  const detail = page.locator("[data-detail]");
  await expect(detail.locator("h2")).toHaveText("Mors 100 Miles - 2025");
  await expect(detail.locator("[data-route-map] path.pf-route")).toHaveCount(1);
  await expect(detail.locator(".pf-profile")).toBeVisible();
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
  expect(problems).toEqual([]);
});

test("the profile, draggable route marker and GPX use the same recorded points", async ({ page, problems }) => {
  const key = "2025-race_mors_100_miles";
  const route = await page.evaluate(() => {
    const r = JSON.parse(document.querySelector("#platform-data").textContent).races.find(r => r.slug === "race_mors_100_miles" && r.date.startsWith("2025"));
    return PlatformCore.decodePolyline(r.route);
  });
  const points = [0, Math.floor(route.length / 2), route.length - 1].map((j, i) => [...route[j], i * 1200, 5 + i, i * 600]);
  await page.route("**/sample-track.json", r => r.fulfill({ json: { start: "2025-09-06T08:00:00Z", zone: "Europe/Copenhagen", points } }));
  await page.route("**/races/?track-test", async r => {
    const res = await r.fetch();
    const html = (await res.text()).replace(/(<script[^>]*id="platform-data"[^>]*>)([\s\S]*?)(<\/script>)/, (_, a, json, b) => {
      const data = JSON.parse(json);
      data.races.filter(r => r.slug === "race_mors_100_miles" && r.date.startsWith("2025")).forEach(r => { r.trackUrl = "/sample-track.json"; });
      return a + JSON.stringify(data) + b;
    });
    await r.fulfill({ response: res, body: html });
  });
  await page.goto(`/races/?track-test#${key}`);
  const profile = page.locator("svg:has([data-profile-dot])");
  await profile.scrollIntoViewIfNeeded();
  await profile.click();
  const readout = page.locator("[data-track-readout]");
  await expect(readout).toContainText("1.20 km · 0:10:00 elapsed · 6 m elevation");
  await expect(readout).toContainText("10:10:00");
  await expect(page.locator("[data-profile-dot]")).toHaveAttribute("cx", "150");
  const marker = page.locator(".pf-track-dot"), start = page.locator(".pf-route__start");
  await marker.dragTo(start);
  await expect(readout).toContainText("0.00 km");
  await expect(page.locator("[data-profile-dot]")).toHaveAttribute("cx", "0");
  const pending = page.waitForEvent("download");
  await page.getByRole("button", { name: "Download GPX" }).click();
  const file = await pending;
  expect(file.suggestedFilename()).toBe(key + ".gpx");
  const xml = require("node:fs").readFileSync(await file.path(), "utf8");
  expect(xml.match(/<trkpt /g)).toHaveLength(points.length);
  expect(xml).toContain("<ele>7</ele><time>2025-09-06T08:20:00.000Z</time>");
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
  const cluster = page.locator("[data-overview-map] .pf-cluster").first();
  const before = await page.locator("[data-overview-map] .pf-marker").count();
  await cluster.click();
  await expect.poll(() => page.locator("[data-overview-map] .pf-marker").count()).toBeGreaterThan(before);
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

test("each race shows its own photos, even when posts share an image folder", async ({ page, problems }) => {
  const data = await platformData(page);
  const covers = data.races.map((r) => r.photos[0]).filter(Boolean);
  expect(new Set(covers).size).toBe(covers.length);
  const photos = data.races.flatMap((r) => r.photos);
  expect(new Set(photos).size).toBe(photos.length);
  const missing = [];
  for (const src of covers) if (!(await page.request.get(src)).ok()) missing.push(src);
  expect(missing).toEqual([]);
  expect(problems).toEqual([]);
});

test("a race report links to its race on the races page", async ({ page, problems }) => {
  await page.goto("/blog/running/2025/09/16/race_mors_100_miles.html");
  await page.locator("[data-race-link]").click();
  await expect(page.locator("[data-detail] h2")).toHaveText("Mors 100 Miles - 2025");
  expect(problems).toEqual([]);
});
