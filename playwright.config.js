// End-to-end tests against the built site (site/_site). Build first: bundle exec jekyll build --drafts --future
const { defineConfig, devices } = require("@playwright/test");

module.exports = defineConfig({
  testDir: "tests/e2e",
  fullyParallel: true,
  forbidOnly: Boolean(process.env.CI),
  reporter: process.env.CI ? [["list"], ["html", { open: "never" }]] : "list",
  use: { baseURL: "http://localhost:4100", trace: "retain-on-failure" },
  webServer: { command: "python3 -m http.server 4100 -d site/_site", url: "http://localhost:4100/", reuseExistingServer: !process.env.CI },
  projects: [
    { name: "mobile", use: { ...devices["Pixel 7"], channel: "chrome" } },
    { name: "desktop", use: { ...devices["Desktop Chrome"], channel: "chrome", viewport: { width: 1366, height: 900 } } }
  ]
});
