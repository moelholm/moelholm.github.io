// Render the real Liquid templates with synthetic inputs, OUTSIDE both site/ and the deploy artifact.
const fs = require("node:fs");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const repo = path.resolve(__dirname, "../..");
const cache = path.join(repo, "node_modules/.cache/garmin-e2e");
const today = "2026-12-12", through = "2026-06-12", gpsId = "980001";
const photo = (id, i = 0) => {
  const url = `https://moelholm-images.pages.dev/activities/${id}/${i.toString(16).padStart(32, "0")}.webp`;
  return { url, thumb: url };
};
const date = (from, days) => new Date(Date.parse(from) + days * 864e5).toISOString().slice(0, 10);
const row = (id, day, i) => ({
  id: String(id + i), source: "garmin", url: `https://connect.garmin.com/modern/activity/${id + i + 1000000}`, public: true, non_training: false,
  name: `Synthetic test session ${id + i}`, date: day, time: "07:00", sport: ["run", "strength", "hiit", "hyrox"][i % 4],
  ...(i % 4 === 0 ? { run_type: i % 8 ? "long" : "workout" } : {}), distance: 5200, moving: 2000, elapsed: 2100, elevation: 40, likes: 7
});
const recent = Array.from({ length: 60 }, (_, i) => row(910000, date(today, -i), i));
recent[12].name = "Long Run | Tempo";
delete recent[12].run_type;
recent[13].name = "HYROX WOD";
// Stack two conditioning sessions and a run in the same daily hybrid bar.
recent[3].date = recent[4].date = recent[2].date;
const archive = Array.from({ length: 35 }, (_, i) => row(920000, date("2025-01-01", i), i)).reverse();
archive.find(a => a.id === "920016").distance = 40000;
archive[0].sport = "swim";  // a sport only in history, bigger than the recent minor ones
archive[archive.length - 1].photos = [photo(archive[archive.length - 1].id)];
Object.assign(archive.find(a => a.id === "920004"), { commute: true, name: "Tempo", description: "#longrun" });
// A few minor sports for the "Other" group, outside the hybrid categories.
recent.push(...[["ride", 900], ["hike", 600], ["walk", 500]].map(([sport, moving], i) =>
  ({ ...row(930000 + i - 1, date(today, -35 - i * 5), 1), name: `Synthetic ${sport}`, sport, moving, elapsed: moving + 60 })));
recent.find(a => a.sport === "ride").commute = true;
recent[0].description = "Synthetic session notes";
recent[0].tags = ["mors2027", "night"];
recent[2].tags = ["mors2027"];
Object.assign(recent[4], { description: "#longrun #Mors2027 #løb", tags: ["mors2027", "løb"] });
archive.find(a => a.id === "920012").tags = ["mors2027", "night"];
recent[8].description = "A very muddy finish!";
recent[15].description = "Result: 9 of 10\nOfficial time: 6:00:00\nTagged notes #position 3 of 40 #official 5:01:02";
recent[1].description = 'Morning notes\nLogged with hevyapp.com\n\nCustom carry\nSet 1: 20 kg - 40m\nSet 2: new format\n\nNext time: 60m';
recent[5].description = "Logged with hevyapp.com\nBench Press\nSet 1: 20 kg x 10 [Warm-up]\nSet 2: 50 kg x 4\nPause Squat\nSet 1: 50 kg x 3";
Object.assign(recent[9], {
  url: "https://connect.garmin.com/modern/activity/871233", moving: null,
  description: "Plan for next week: Squat\nSet 1: 200 kg x 5"
});
Object.assign(recent[17], {
  url: "https://connect.garmin.com/modern/activity/871234", photos: [photo(910017)],
  description: "Logged with hevyapp.com\nBench Press\nSet 1: 40 kg x 3\nRow\nSet 1: 500 m in 120 s"
});
recent[21].description = "Logged with hevyapp.com\n" + ["Squat", "Deadlift", "Bench Press", "Overhead Press", "Bent Over Row"]
  .map(name => `${name} (Barbell)\nSet 1: 30 kg x 3`).join("\n\n");
archive[1].sport = "workout";
archive.find(a => a.sport === "strength" && a !== archive[1]).description = "Logged with hevyapp.com\nBench Press\nSet 1: 60 kg x 12";
archive[1].description = "Logged with hevyapp.com\n\nBench Press\nSet 1: 30 kg x 4 [Warm-up]";
recent[0].photos = [photo(recent[0].id)];
recent[1].photos = [photo(recent[1].id)];
for (const session of [...recent, ...archive]) {
  if (session.description?.includes("Logged with hevyapp.com")) {
    session.strength_digest = require("node:crypto").createHash("sha256").update(session.description).digest("hex");
  }
}

function setup() {
  fs.mkdirSync(cache, { recursive: true });
  const work = fs.mkdtempSync(path.join(cache, "run-"));
  const source = path.join(work, "source"), build = path.join(work, "build");
  process.env.GARMIN_E2E_BUILD = build;
  fs.mkdirSync(source, { recursive: true });
  for (const file of ["_includes", "_layouts", "_config.yml", "index.md", "races.html", "training.html", "training-history-index.json", "training-photos.json"]) {
    fs.cpSync(path.join(repo, "site", file), path.join(source, file), { recursive: true });
  }
  function write(file, content) {
    const target = path.join(source, file);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, typeof content === "string" ? content : JSON.stringify(content));
  }
  fs.appendFileSync(path.join(source, "_config.yml"), '\ntime: "2027-01-01 12:00:00 +0000"\n');
  write("race_calendar_2027.md", `---
permalink: /race-calendar-2027/
races:
  - date: "2027-01-09"
    title: Winter trail
    status: pending
---
`);
  write("race_calendar_2025.md", `---
layout: default
permalink: /race-calendar-2025/
races:
  - { date: "2025-09-06", title: Synthetic race, url: "https://synthetic.example.org", status: pending }
  - { date: "2025-10-04", title: Garmin only trail race, url: "https://maybe.example.org", status: maybe }
  - { date: "${recent[15].date}", title: Tagged race, url: "https://calendar.example.org", status: pending }
---
{% for race in page.races %}{% include race_row.html date=race.date title=race.title url=race.url blog_url=race.blog_url status=race.status %}{% endfor %}
`);
  const legacy = { ...recent[0], id: "999999", public: undefined, distance: 1000000, name: "unverified-legacy-sentinel" };
  write("_data/training.json", [legacy, ...recent]);
  const months = [...new Set(archive.map(a => a.date.slice(0, 7)))];
  write("_data/training_history.json", { through, months, by_id: { ...Object.fromEntries(archive.map(a => [a.id, a.date.slice(0, 7)])),
    "980002": "2025-10", [gpsId]: "2025-09" } });
  const gallery = Array.from({ length: 25 }, (_, i) => photo(980002, i));
  write("training/history/2025-10.json", [
    { ...row(980002, "2025-10-04", 0), public: false, description: "Not for publication" },
    { ...row(980002, "2025-10-04", 0), run_type: "race", photos: gallery,
      description: "Official time: 1h 01m 10s\nResult*: 160 of 475 finishers (709 starters)\n\nMy first trail! <b>Wow</b>\nhttps://example.org/results?id=1&race=2" }
  ]);
  for (const month of months) write(`training/history/${month}.json`, archive.filter(a => a.date.startsWith(month)));
  write("blog_collections/_running/2025-09-06-synthetic.md",
    `---\ntitle: Synthetic race\nrace_date: 2025-09-06\ntags: [race]\nrace_latitude: 56.8\nrace_longitude: 8.8\ndistance_km: 2.4\nrace_activity_id: "${gpsId}"\n---\nWhat a **finish**!\n\n{% include blog_race_summary.html %}\n\n![Report photo](/img_running/frontpage.jpg)\n`);
  const race = (id, rest) => ({ id, source: "garmin", url: `https://connect.garmin.com/modern/activity/${Number(id) + 1000000}`, non_training: false,
    run_type: "race", photos: [], ...rest });
  write("_data/races.json", [
    race(gpsId, { url: "https://connect.garmin.com/modern/activity/871235",
      name: "Synthetic race", date: "2025-09-06", time: "10:00", sport: "run", distance: 2400,
      elevation: 4, moving: 1150, elapsed: 1200, likes: 3, start: [56.8, 8.8] }),
    race("980002", { name: "Garmin only trail race", date: "2025-10-04", time: "09:00", sport: "trail_run", distance: 12345,
      elevation: 210, moving: 3500, elapsed: 3723, likes: 5, start: [56.1, 10.2],
      photos: gallery }),
    // Close enough to cluster with 980002 at the initial zoom, but distinct when zoomed in.
    race(recent[8].id, { name: "Garmin trail marathon", date: recent[8].date, time: "09:00", sport: "trail_run", distance: 44200,
      elevation: 900, moving: 18000, elapsed: 19000, likes: 2, start: [56.12, 10.18] }),
    race(recent[15].id, { name: "Tagged race", date: recent[15].date, time: "09:00", sport: "run", distance: 50000,
      elevation: 100, moving: 20000, elapsed: 21000, likes: 1, start: [55.5, 9.5], race_info: {
        results: "https://results.example.org/tagged", website: "https://tagged.example.org", position: "3 of 40", duration: "5h01m02s" } }),
    race("980004", { name: "Tagged report race", date: "2025-11-08", time: "09:00", sport: "run", distance: 21300,
      elevation: 50, moving: 6000, elapsed: 6100, likes: 1, race_info: {
        results: "https://results.example.org/tag", website: "https://tag.example.org", position: "2 of 30", duration: "1h40m00s", distance: 21.1 } })
  ]);
  write("blog_collections/_running/2025-11-08-tagged-report.md",
    `---\ntitle: Tagged report race\nrace_date: 2025-11-08\ntags: [race]\ndistance_km: 25\nduration_formatted: '1h50m00s'\nrace_results_official: https://results.example.org/post\nrace_website: https://post.example.org\nrace_activity_id: "980004"\n---\n{% capture rows %}\nPosition|9 of 30;\n{% endcapture %}\n{% assign rows_array = rows | split: \";\" %}\n{% include blog_race_summary.html rows=rows_array %}\n`);
  write("blog_collections/_running/2025-10-11-report-only.md",
    `---\ntitle: Report only race\nrace_date: 2025-10-11\ntags: [race]\ndistance_km: 10\nrace_activity_id: "980003"\n---\n{% include blog_race_summary.html %}\n`);
  write(`_data/routes/${gpsId}.json`, { track: true, public_gpx: true });
  write(`assets/race-tracks/${gpsId}.json`, { start: "2025-09-06T08:00:00Z", zone: "Europe/Copenhagen",
    points: [[56.8, 8.8, 0, 5, 0], [56.81, 8.81, 1200, 9, 600], [56.82, 8.8, 2400, 7, 1200]] });
  const [cmd, ...args] = (process.env.TEST_JEKYLL || "bundle exec jekyll").split(/\s+/);
  const strength = path.join(source, "training/strength");
  execFileSync("python3", [path.join(repo, "tools/build_strength.py"), source, strength, path.join(work, "strength-cache.json")]);
  execFileSync(process.execPath, [path.join(repo, "tools/build_run_highlights.js"), source]);
  execFileSync(cmd, [...args, "build", "--source", source, "--config", path.join(source, "_config.yml"),
    "--destination", build, "--drafts", "--future"], { cwd: path.join(repo, "site"), stdio: "inherit" });
  for (const file of ["index.html", "training/index.html", "training/history/index.json"]) {
    if (fs.readFileSync(path.join(build, file), "utf8").includes(legacy.name)) throw Error("Rendered an unverified activity");
  }
  return () => fs.rmSync(work, { recursive: true, force: true });
}

async function useGarminFixture(page) {
  // Only test browser responses are replaced. Static assets come from the normal preview build.
  await page.route(url => url.hostname === "localhost" && (url.pathname.startsWith("/training/history/") || url.pathname.startsWith("/training/strength/") ||
    ["/", "/training/", "/race-calendar-2025/", "/training/photos.json", "/races/", "/blog/running/2025/09/06/synthetic.html",
      "/blog/running/2025/10/11/report-only.html", `/assets/race-tracks/${gpsId}.json`].includes(url.pathname)),
    route => {
      const { pathname } = new URL(route.request().url());
      return route.fulfill({ path: path.join(process.env.GARMIN_E2E_BUILD, pathname, pathname.endsWith("/") ? "index.html" : "") });
    });
}

module.exports = setup;
module.exports.useGarminFixture = useGarminFixture;
module.exports.archive = archive;
module.exports.recent = recent;
module.exports.today = today;
