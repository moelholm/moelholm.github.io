const { test, expect, platformData } = require("./fixtures");

const sessions = (page) => page.locator("[data-sessions] .pf-session");

test("filters by sport and run type", async ({ page, problems }) => {
  await page.goto("/training/");
  const data = await platformData(page);
  await expect(page.locator("[data-summary]")).toHaveText(`${data.activities.length} sessions`);
  await expect(sessions(page)).toHaveCount(25);
  await page.locator("[data-show-more]").click();
  await expect(sessions(page)).toHaveCount(Math.min(50, data.activities.length));

  await page.locator('[data-sports] [data-value="Strength"]').click();
  await expect(page.locator("[data-run-types]")).toBeHidden();
  await expect(sessions(page).locator(".pf-tag").first()).toHaveText("Strength");

  await page.locator('[data-sports] [data-value="Running"]').click();
  await page.locator('[data-run-types] [data-value="long"]').click();
  await expect(sessions(page).locator(".pf-tag").first()).toHaveText("Long run");
  await expect(page).toHaveURL(/sport=Running&type=long/);
  expect(problems).toEqual([]);
});

test("steps through weeks and months, and the heatmap opens a day's week", async ({ page, problems }) => {
  await page.goto("/training/");
  await expect(page.locator("[data-volume] .pf-bar")).toHaveCount(27);
  await expect(page.locator('[data-step="-1"]')).toBeDisabled();

  await page.locator('[data-views] [data-value="week"]').click();
  await expect(page.locator("[data-volume] .pf-bar")).toHaveCount(7);
  await expect(page.locator('[data-step="1"]')).toBeDisabled();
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

test("unknown view or date in the address falls back to the six-month view", async ({ page, problems }) => {
  await page.goto("/training/");
  const latest = (await platformData(page)).activities.map((a) => a.date).sort().pop();
  const later = new Date(Date.parse(latest) + 10 * 864e5).toISOString().slice(0, 10);
  await page.goto(`/training/?view=${encodeURIComponent("<img src=x onerror=window.__pwn=1>")}&date=${later}`);
  await expect(page.locator('[data-views] [data-value="all"]')).toHaveClass(/is-active/);
  await expect(page.locator("[data-stats] img")).toHaveCount(0);
  expect(await page.evaluate(() => window.__pwn)).toBeUndefined();
  expect(problems).toEqual([]);
});
