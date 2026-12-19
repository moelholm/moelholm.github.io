const fs = require("fs");
const path = require("path");
const { test, expect } = require("./fixtures");

const SITE = path.join(__dirname, "../../site/_site");

test("post claps invite the first reader, thank only after saving and allow undo", async ({ page, problems }) => {
  const slug = "/blog/running/2025/09/16/race_mors_100_miles";
  const methods = [];
  await page.route("**/likes?slug=**", route => {
    const request = route.request();
    expect(new URL(request.url()).searchParams.get("slug")).toBe(slug);
    methods.push(request.method());
    if (methods.length === 2) return route.fulfill({ status: 503 });
    const liked = request.method() === "POST";
    return route.fulfill({ json: { slug, liked, likes: liked ? 1 : 0 } });
  });
  await page.goto(slug + ".html");
  const prompt = page.locator(".post-applause-box");
  const buttons = page.locator(".js-like-button");
  await expect(prompt).toContainText("Enjoyed the race report?");
  await expect(buttons).toHaveText(["👏 Give a clap", "👏 Give a clap"]);
  await buttons.last().click();
  await expect(prompt).toContainText("Try again");
  await expect(prompt).not.toContainText("Thanks");
  await buttons.last().click();
  await expect(prompt).toContainText("Thanks for the clap!");
  await expect(buttons).toHaveText(["👏 Undo clap 1", "👏 Undo clap 1"]);
  await buttons.first().click();
  await expect(prompt).toContainText("Enjoyed the race report?");
  await expect(buttons).toHaveText(["👏 Give a clap", "👏 Give a clap"]);
  expect(methods).toEqual(["GET", "POST", "POST", "DELETE"]);
  expect(problems).toEqual([]);
});

test("platform documents stay under the initial HTML transfer budget", async ({}, testInfo) => {
  test.skip(testInfo.project.name !== "desktop", "same static HTML on both devices");
  const { gzipSync } = require("node:zlib");
  for (const file of ["index.html", "training/index.html", "races/index.html"]) {
    expect(gzipSync(fs.readFileSync(path.join(SITE, file))).length, file).toBeLessThan(48 * 1024);
  }
});
const PAGES = ["/", "/races/", "/training/", "/toots/", "/running/", "/tags.html", "/about.html",
  "/race-calendar-2026/", "/race-calendar-2027/", "/blog/running/2025/09/16/race_mors_100_miles.html"];

for (const url of PAGES) {
  test(`${url} loads cleanly and fits the viewport`, async ({ page, problems }) => {
    await page.goto(url);
    await page.waitForLoadState("networkidle");
    await expect(page.locator(".navbar")).toBeVisible();
    expect(problems).toEqual([]);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow).toBeLessThanOrEqual(0);
  });
}

for (const url of ["/toots/", "/404.html", "/software_engineering.html"]) {
  test(`${url} uses the shared page header`, async ({ page }) => {
    await page.goto(url);
    await expect(page.locator(".page-head__eyebrow")).toBeVisible();
    await expect(page.locator("h1.page-head__title")).toHaveCount(1);
    await expect(page.locator("main h1")).toHaveCount(1);
  });
}

test("About centers the terrier portrait and aligns the desktop photo row", async ({ page, isMobile }) => {
  await page.goto("/about.html");
  const galleries = page.locator(".pf-about-intro .pf-photos");
  const gallery = await galleries.first().boundingBox();
  const terrier = await galleries.first().locator("img").boundingBox();
  const runner = await galleries.last().locator("img").first().boundingBox();
  expect(Math.abs(terrier.x + terrier.width / 2 - gallery.x - gallery.width / 2)).toBeLessThan(1);
  expect(Math.abs(terrier.width - runner.width)).toBeLessThan(1);
  if (!isMobile) expect(Math.abs(terrier.y - runner.y)).toBeLessThan(1);
});

for (const [old, target] of [["/race-map/", "/races/"], ["/race-intelligence/", "/races/"], ["/races-2026/", "/races/"], ["/activities/", "/training/"]]) {
  test(`${old} redirects to ${target}`, async ({ page, problems }) => {
    await page.goto(old);
    await expect(page).toHaveURL(new RegExp(`${target}$`));
    expect(problems).toEqual([]);
  });
}

test("mobile menu opens from the toggler", async ({ page, problems, isMobile }) => {
  test.skip(!isMobile, "toggler is only shown on small screens");
  await page.goto("/");
  await page.locator(".navbar-toggler").click();
  await expect(page.locator("#navBar")).toBeVisible();
  await expect(page.locator("#navBar a[href='/races/']")).toBeVisible();
  expect(problems).toEqual([]);
});

// Static check of every built page: root-relative links and assets must exist in the build output.
test("internal links and assets resolve", async ({}, testInfo) => {
  test.skip(testInfo.project.name !== "desktop", "static check, run once");
  const files = [];
  (function walk(dir) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.name.endsWith(".html")) files.push(full);
    }
  })(SITE);

  const exists = (url) => {
    const clean = decodeURIComponent(url.split(/[?#]/)[0]);
    const target = path.join(SITE, clean);
    return [target, target + ".html", path.join(target, "index.html")].some((f) => fs.existsSync(f) && fs.statSync(f).isFile());
  };
  const broken = new Set();
  for (const file of files) {
    const html = fs.readFileSync(file, "utf8");
    for (const [, url] of html.matchAll(/(?:href|src)="(\/(?!\/)[^"]*)"/g)) {
      if (!exists(url)) broken.add(`${url} (in ${path.relative(SITE, file)})`);
    }
  }
  expect([...broken]).toEqual([]);
});
