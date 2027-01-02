const { test, expect } = require("./fixtures");

test("the year in review fills every section from the data and shows the race gallery", async ({ page, problems }) => {
  await page.goto("/blog/running/2026/12/31/2026_running_year_in_review.html");
  const review = page.locator("[data-year-review]");
  await expect(review.locator('[data-yr="numbers"]')).toContainText(/In 2026 I ran [\d,]+K/);
  await expect(review.locator('[data-yr="volume"]')).toContainText("My peak week was the week of");
  await expect(review.locator("[data-yr-training]", { hasText: "Loading" })).toHaveCount(0);
  await expect(review.locator('[data-yr="months"] .pf-bar')).toHaveCount(12);
  expect(await review.locator('[data-yr="weeks"] .pf-bar').count()).toBeGreaterThanOrEqual(52);
  await expect(review.locator('[data-yr="races"] tbody tr').first()).toBeVisible();
  await expect(review.locator('[data-yr="best-times"] tbody tr').first()).toBeVisible();
  await expect(review.locator('[data-yr="other"] tbody tr').first()).toBeVisible();
  await expect(review.locator('[data-yr="other"]')).not.toContainText("walks, rides and commutes");
  await expect(review.locator("#other-sports ~ #race-gallery")).toHaveCount(1);
  await expect(review.locator('[data-yr="highlights"]')).toContainText("Top-3 finishes:");
  await expect(review.locator('[data-yr="highlights"] tr', { hasText: "FiT Nytårs" })).toContainText("2025");
  expect(await review.locator('[data-yr="highlights"] td').evaluateAll(cells => cells.filter(td => td.querySelectorAll("code").length > 1).length)).toBe(0);
  await expect(review.locator('[data-yr="best-times"]')).toContainText("timed events");
  await expect(review.locator('[data-yr="best-times"] tr', { hasText: "Backyard ultra" })).toContainText("21 yards · 140.8K");
  await expect(review.locator('[data-yr="highlights"] tr', { hasText: "Wayout" })).toContainText("+1 yard further");

  const volume = review.locator('[data-yr="volume"]');
  await expect(volume.locator('p:has-text("My peak week") a[href*="view=week"]')).toHaveCount(1);
  await expect(volume.locator('p:has-text("longest training run") a[href*="activity="]')).toHaveCount(1);
  await expect(review.locator('[data-yr="numbers"] a[href*="view=year"]').first()).toBeVisible();
  await expect(review.locator('[data-yr="races"] p a[href^="/races/?year=2026"]').first()).toBeVisible();

  const time = review.locator('[data-yr="races"] tbody tr td:nth-child(4) code').first();
  const box = await time.boundingBox(), lineHeight = parseFloat(await time.evaluate(el => getComputedStyle(el).lineHeight));
  expect(box.height).toBeLessThan(lineHeight * 1.5);

  const photos = review.locator(".year-review__race .pf-photos a.spotlight[href] img");
  const stated = Number((await review.locator("#race-gallery + p").textContent()).match(/All (\d+) photos/)[1]);
  await expect(photos).toHaveCount(stated);
  expect(stated).toBeGreaterThan(0);
  await photos.first().scrollIntoViewIfNeeded();
  await review.locator(".year-review__race .pf-photos a.spotlight").first().focus();
  await page.keyboard.press("Enter");
  await expect(page.locator("#spotlight")).toBeVisible();
  expect(problems).toEqual([]);
});
