const { test, expect, platformData } = require("./fixtures");
const { useGarminFixture } = require("./garmin-fixture");

test("upcoming races work before next year's calendar exists", async ({ page }) => {
  await useGarminFixture(page);
  await page.goto("/");
  const calendar = page.locator(".pf-tile", { hasText: "Race calendar" });
  await expect(calendar).toHaveAttribute("href", "/race-calendar-2027/");
  await expect(calendar).toContainText("Next: Winter trail");
});

test("year pills switch the season and race rows open the race on the races page", async ({ page, problems }) => {
  await page.goto("/");
  await expect(page.locator('a[href^="/training/?activity="]').first()).toHaveAttribute("href", /^\/training\/\?activity=\d+$/);
  const pills = page.locator("[data-year-pills] [data-year]");
  await expect(pills.first()).toHaveAttribute("aria-pressed", "true");
  const data = await platformData(page);
  const year = await pills.nth(1).getAttribute("data-year");
  await pills.nth(1).click();
  await expect(pills.nth(1)).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator("[data-season-title]")).toContainText(year);

  const races = data.races.filter((r) => r.date.startsWith(year));
  await expect(page.locator("[data-season-races] .pf-racerow")).toHaveCount(races.length);

  const link = page.locator("[data-season-races] .pf-racerow__main").first();
  const name = (await link.locator("strong").textContent()).trim();
  await link.click();
  await expect(page).toHaveURL(/\/races\/#/);
  await expect(page.locator("[data-detail] h2")).toContainText(name);
  expect(problems).toEqual([]);
});

test("hybrid donut covers the last full month and only the three training categories", async ({ page, problems }) => {
  await useGarminFixture(page);
  await page.clock.setFixedTime(new Date("2026-12-11T12:00:00Z"));
  await page.goto("/");
  await expect(page.getByRole("link", { name: "November 2026" })).toHaveAttribute("href", "/training/?date=2026-11-01");
  const chart = page.locator("[data-sports]");
  await expect(chart.locator("svg")).toHaveAttribute("aria-label", "17h 30m 30 sessions");
  await expect(chart.locator(".pf-legend strong")).toHaveText(["Running · 27%", "Strength · 27%", "Conditioning (HYROX) · 47%"]);
  await expect(chart.locator(".pf-legend small")).toHaveText(["4 h 40 min · 8 sessions", "4 h 40 min · 8 sessions", "8 h 10 min · 14 sessions"]);
  await chart.getByRole("link", { name: /Conditioning/ }).click();
  await expect(page.locator("[data-range-label]")).toHaveText("November 2026");
  await expect(page.getByRole("button", { name: "Conditioning (HYROX)", exact: true })).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator("[data-summary]")).toHaveText("14 sessions");
  await page.locator('[data-sports] [data-value="Strength"]').click();
  await expect(page.locator("[data-summary]")).toHaveText("8 sessions");
  await expect(page.locator("[data-sessions]")).toContainText("HYROX WOD");
  expect(problems).toEqual([]);
});

test("season figures and the race mix jump to the matching races", async ({ page, problems }) => {
  await page.goto("/");
  const year = await page.locator("[data-year-pills] [aria-pressed=true]").getAttribute("data-year");
  await page.locator("[data-season-kpis] .pf-kpi").first().click();
  await expect(page).toHaveURL(new RegExp(`/races/\\?year=${year}$`));
  await expect(page.locator(`[data-years] [data-value="${year}"]`)).toHaveAttribute("aria-pressed", "true");

  await page.goBack();
  const type = page.locator("[data-season-mix] .pf-legend a").first();
  const href = await type.getAttribute("href");
  await type.click();
  const chosen = new URL(href, "http://x").searchParams.get("type");
  await expect(page.locator(`[data-types] [data-value="${chosen}"]`)).toHaveAttribute("aria-pressed", "true");
  expect(problems).toEqual([]);
});

test("the training split jumps to that sport on the training page", async ({ page, problems }) => {
  await useGarminFixture(page);
  await page.clock.setFixedTime(new Date("2026-12-12T12:00:00Z"));
  await page.goto("/");
  await page.locator("[data-sports] .pf-legend a", { hasText: "Running" }).click();
  await expect(page).toHaveURL(/\/training\/\?date=2026-11-01&sport=Running/);
  await expect(page.locator('[data-sports] [data-value="Running"]')).toHaveAttribute("aria-pressed", "true");
  expect(problems).toEqual([]);
});

test("latest training opens the session on the training page", async ({ page, problems }) => {
  await useGarminFixture(page);
  await page.goto("/");
  const activity = page.locator(".pf-latest a[href^='/training/?activity=']").first();
  await expect(activity).toContainText("35 min");
  const name = await activity.locator("strong").textContent();
  await activity.click();
  await expect(page.locator("[data-activity-dialog] h2")).toHaveText(name);
  expect(problems).toEqual([]);
});

test("the hero shows the whole cover photo as a card that opens in the photo viewer", async ({ page, problems }) => {
  await page.goto("/");
  const img = page.locator(".pf-hero-photo img");
  await expect(img).toBeVisible();
  await expect(page.locator(".pf-hero-photo figcaption")).toContainText("UTMB CCC 2024");
  const box = await img.evaluate((el) => ({ w: el.clientWidth, h: el.clientHeight, nw: el.naturalWidth, nh: el.naturalHeight }));
  expect(box.nw).toBeGreaterThan(0);
  expect(Math.abs(box.h / box.w - box.nh / box.nw)).toBeLessThan(0.02);
  const hero = await page.locator(".pf-hero").boundingBox();
  const card = await page.locator(".pf-hero-photo").boundingBox();
  expect(card.y + card.height).toBeLessThanOrEqual(hero.y + hero.height + 1);

  await img.click();
  const viewer = page.locator("#spotlight");
  await expect(viewer).toBeVisible();
  await expect(viewer.locator("img").first()).toHaveAttribute("src", /\/img_running\/frontpage\.jpg$/);
  await viewer.locator(".spl-close").click();
  await expect(viewer).toBeHidden();
  expect(problems).toEqual([]);
});
