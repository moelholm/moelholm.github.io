// End-to-end tests against the built site (site/_site). Build first: bundle exec jekyll build --drafts --future
const { defineConfig, devices } = require("@playwright/test");
const port = Number(process.env.E2E_PORT || 4100);
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("Invalid E2E_PORT");
const baseURL = `http://localhost:${port}`;

module.exports = defineConfig({
  testDir: "tests/e2e",
  globalSetup: require.resolve("./tests/e2e/strava-fixture"),
  fullyParallel: true,
  forbidOnly: Boolean(process.env.CI),
  reporter: process.env.CI ? [["list"], ["html", { open: "never" }]] : "list",
  use: { baseURL, trace: "retain-on-failure" },
  webServer: { command: `python3 -m http.server ${port} --bind 127.0.0.1 -d site/_site`, url: baseURL, reuseExistingServer: false },
  projects: [
    { name: "mobile", use: { ...devices["Pixel 7"], channel: "chrome" } },
    { name: "desktop", use: { ...devices["Desktop Chrome"], channel: "chrome", viewport: { width: 1366, height: 900 } } }
  ]
});
