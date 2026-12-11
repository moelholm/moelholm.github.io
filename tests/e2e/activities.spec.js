const { test, expect } = require("./fixtures");

test("activities are paged 25 at a time", async ({ page, problems }) => {
  await page.goto("/activities/");
  const cards = page.locator("[data-paginate] > *");
  const total = await cards.count();
  test.skip(total <= 25, "needs more than one page of activities");
  await expect(page.locator("[data-paginate] > :visible")).toHaveCount(25);
  const pager = page.locator(".pf-pager");
  await expect(pager.locator('[aria-current="page"]')).toHaveText("1");
  await pager.getByRole("button", { name: "Next page" }).click();
  await expect(pager.locator('[aria-current="page"]')).toHaveText("2");
  await expect(page.locator("[data-paginate] > :visible")).toHaveCount(Math.min(25, total - 25));
  await pager.locator(".pf-pill").filter({ hasText: String(Math.ceil(total / 25)) }).click();
  await expect(page.locator("[data-paginate] > :visible")).toHaveCount(total % 25 || 25);
  expect(problems).toEqual([]);
});
