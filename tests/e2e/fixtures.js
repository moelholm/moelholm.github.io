// Hermetic page fixture: CDN libraries are served from node_modules (same versions and SRI hashes as
// site/_layouts/default.html), map tiles are a blank image and every other external request is dropped.
// Page errors and failing same-origin requests are collected so each test can assert a clean page.
const base = require("@playwright/test");
const path = require("path");

const nm = (file) => path.join(__dirname, "../../node_modules", file);
const CDN = {
  "https://cdn.jsdelivr.net/npm/spotlight.js@0.7.8/dist/spotlight.bundle.js": nm("spotlight.js/dist/spotlight.bundle.js"),
  "https://stackpath.bootstrapcdn.com/bootstrap/4.3.1/css/bootstrap.min.css": nm("bootstrap/dist/css/bootstrap.min.css"),
  "https://stackpath.bootstrapcdn.com/bootstrap/4.3.1/js/bootstrap.min.js": nm("bootstrap/dist/js/bootstrap.min.js"),
  "https://code.jquery.com/jquery-3.3.1.slim.min.js": nm("jquery/dist/jquery.slim.min.js"),
  "https://cdnjs.cloudflare.com/ajax/libs/popper.js/1.14.7/umd/popper.min.js": nm("popper.js/dist/umd/popper.min.js"),
  "https://unpkg.com/leaflet@1.9.4/dist/leaflet.css": nm("leaflet/dist/leaflet.css"),
  "https://unpkg.com/leaflet@1.9.4/dist/leaflet.js": nm("leaflet/dist/leaflet.js"),
  "https://unpkg.com/leaflet.markercluster@1.5.3/dist/MarkerCluster.css": nm("leaflet.markercluster/dist/MarkerCluster.css"),
  "https://unpkg.com/leaflet.markercluster@1.5.3/dist/leaflet.markercluster.js": nm("leaflet.markercluster/dist/leaflet.markercluster.js"),
  "https://unpkg.com/timeago.js@4.0.2/dist/timeago.min.js": nm("timeago.js/dist/timeago.min.js")
};
const TILE = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==", "base64");

exports.test = base.test.extend({
  problems: [async ({ page, baseURL }, use) => {
    const problems = [];
    page.on("pageerror", (err) => problems.push("pageerror: " + err.message));
    page.on("response", (res) => {
      if (res.url().startsWith(baseURL) && res.status() >= 400) problems.push(res.status() + " " + res.url());
    });
    await page.route(/^https?:\/\/(?!localhost)/, (route) => {
      const url = route.request().url();
      if (CDN[url]) return route.fulfill({ path: CDN[url] });
      if (url.includes("tile.openstreetmap.org")) return route.fulfill({ body: TILE, contentType: "image/png" });
      // Use a local image for both the live archive and the pre-migration comparison build.
      if (/^https:\/\/(?:(?:garmin-photos\.)?moelholm-images\.pages\.dev\/activities\/|[a-z0-9]+\.cloudfront\.net\/)/.test(url)) return route.fulfill({ path: "site/img/2016-10-15-gherkin-tests.png", contentType: "image/png" });
      return route.abort();
    });
    await use(problems);
  }, { auto: true }]
});
exports.expect = base.expect;

// The JSON the pages embed for the dashboard and races page.
exports.platformData = (page) => page.evaluate(() => JSON.parse(document.getElementById("platform-data").textContent));
