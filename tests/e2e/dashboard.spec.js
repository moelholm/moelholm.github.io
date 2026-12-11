const { test, expect, platformData } = require("./fixtures");

test("year pills switch the season and race rows open the race on the races page", async ({ page, problems }) => {
  await page.goto("/");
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

test("training split lists HIIT together with HYROX", async ({ page, problems }) => {
  await page.goto("/");
  await expect(page.locator("[data-sports]")).not.toContainText("HighIntensityIntervalTraining");
  await expect(page.locator("[data-sports]")).not.toContainText("HybridRacing");
  expect(problems).toEqual([]);
});
