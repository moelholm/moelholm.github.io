const test = require("node:test");
const assert = require("node:assert/strict");
const Core = require("../../site/js/platform-core.js");
const Review = require("../../site/js/year-review.js");

function run(id, date, km, extra) {
  return Object.assign({ id: id, name: "Run " + id, date: date, sport: "run", distance: km * 1000, elevation: 10, elapsed: km * 300, public: true }, extra);
}

test("weeks belong to the year of their Monday, and a race week gets a separate biggest training week", () => {
  const t = Review.training([
    run(1, "2025-12-29", 50), run(2, "2026-01-02", 50),  // Monday in 2025: not a 2026 week
    run(3, "2026-03-02", 20), run(4, "2026-03-05", 20),
    run(5, "2026-05-30", 100, { run_type: "race", name: "24h" }), run(6, "2026-05-26", 10),
    run(7, "2026-12-28", 15), run(8, "2027-01-02", 15),  // Monday in 2026: the whole week counts
    run(8, "2027-01-02", 15)                              // the same session in two sources counts once
  ], "2026", "2027-01-02");
  assert.equal(t.runs.count, 6);
  assert.equal(t.peakWeek.monday, "2026-05-25");
  assert.deepEqual(t.peakWeek.races.map((a) => a.name), ["24h"]);
  assert.equal(t.peakTrainingWeek.monday, "2026-03-02");
  assert.equal(t.weeks.find((w) => w.monday === "2026-12-28").km, 30);
  assert.ok(!t.weeks.some((w) => w.monday === "2025-12-29"));
});

test("a peak week without races has no separate training week, and the weekly average covers the year so far", () => {
  const t = Review.training([run(1, "2026-01-05", 30), run(2, "2026-01-12", 10)], "2026", "2026-01-14");
  assert.equal(t.peakTrainingWeek, null);
  assert.equal(Math.round(t.runs.weeklyKm), 20);
});

test("other sports leave out walks, rides and commutes", () => {
  const t = Review.training([
    run(1, "2026-02-01", 10),
    { id: 2, date: "2026-02-02", sport: "strength", distance: 0, elevation: 0, elapsed: 3600, public: true },
    { id: 3, date: "2026-02-03", sport: "ride", distance: 20000, elevation: 0, elapsed: 3600, public: true, non_training: true },
    { id: 4, date: "2026-02-04", sport: "hike", distance: 8000, elevation: 0, elapsed: 7200, public: false }
  ], "2026", "2026-12-31");
  assert.deepEqual(t.otherSports.map((g) => g.label), ["Strength"]);
});

test("best times skip fixed-time events and mark a personal best only when no earlier race was faster", () => {
  const races = Core.prepareRaces([
    { title: "City Half 2025", slug: "a", date: "2025-06-01", distance: 21.1, duration: "1h30m00s", tags: ["race", "running", "halfmarathon"] },
    { title: "City Half 2026", slug: "a", date: "2026-06-01", distance: 21.1, duration: "1h31m00s", tags: ["race", "running", "halfmarathon"] },
    { title: "Marathon 2026", slug: "b", date: "2026-05-10", distance: 42.2, duration: "3h00m00s", tags: ["race", "running", "marathon"] },
    { title: "Trollrun 2026 - 6 Hours", slug: "c", date: "2026-11-07", distance: 52, duration: "6h00m00s", tags: ["race", "running", "ultrarunning"] }
  ]);
  const best = Review.bestTimes(races, "2026");
  assert.deepEqual(best.map((b) => [b.band.key, b.pb]), [["half", false], ["marathon", true]]);
  assert.equal(best[0].previous.year, "2025");
});

test("an overnight race makes the next day active too", () => {
  const t = Review.training([
    run(1, "2026-05-30", 190, { time: "12:00", elapsed: 24 * 3600, run_type: "race" }),
    run(2, "2026-06-01", 10, { time: "23:30", elapsed: 1800 })  // finishes exactly at midnight
  ], "2026", "2026-12-31");
  assert.equal(t.activeDays, 3);
});

test("timed events rank by distance or yards, taking the event length from the last duration in the title", () => {
  const races = Core.prepareRaces([
    { title: "24 Timer ved Havet - 12 Timers Singleløb", slug: "a", date: "2024-06-01", distance: 103, duration: "12h00m00s", tags: ["race", "running"] },
    { title: "Backyard Ultra | 113.9K (17 x 6.706m)", slug: "b", date: "2024-03-30", distance: 119, duration: "17h00m00s", tags: ["race", "running"] },
    { title: "Backyard Ultra 2026 | 21 Yards (140K)", slug: "b", date: "2026-03-27", distance: 140.7, duration: "21h00m00s", tags: ["race", "running"] },
    { title: "Grenaa - 6 timers", slug: "c", date: "2026-03-14", distance: 71, duration: "6h00m00s", tags: ["race", "running"] },
    { title: "Trollrun 2026 - 6 Hours", slug: "d", date: "2026-11-07", distance: 68, duration: "6h00m00s", tags: ["race", "running"] },
    { title: "Åbybro 10 dages løb | Day 1", slug: "e", date: "2026-08-22", distance: 60, duration: "8h00m00s", tags: ["race", "running"] }
  ]);
  assert.equal(Review.timedBandOf(races.find((r) => r.slug === "a")).key, "12h");
  const best = Review.bestTimed(races, "2026");
  assert.deepEqual(best.map((b) => [b.band.key, b.race.slug, b.pb]), [["6h", "c", true], ["backyard", "b", true]]);
  assert.equal(Review.yardsOf(best[1].previous), 17);
});
