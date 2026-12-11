const test = require("node:test");
const assert = require("node:assert/strict");
const RaceTypes = require("../../site/js/race-types.js");
const Core = require("../../site/js/platform-core.js");

function race(overrides) {
  return Object.assign({
    title: "Some Race 2025", url: "/blog/running/some_race", date: "2025-05-10", distance: 10, elevation: "",
    duration: "1h00m00s", position: "", tags: ["race"], photos: []
  }, overrides);
}

test("race types follow the site's tag rules", () => {
  assert.deepEqual(RaceTypes.of({ tags: ["trailrunning"], distance: 20 }), ["trail"]);
  assert.deepEqual(RaceTypes.of({ tags: [], distance: 10 }), ["road"]);
  assert.deepEqual(RaceTypes.of({ tags: ["trailrunning"], distance: 53 }), ["trail", "ultra"]);
  assert.deepEqual(RaceTypes.of({ tags: ["backyard-ultra", "trailrunning"], distance: 60 }), ["backyard", "trail", "ultra"]);
  assert.deepEqual(RaceTypes.of({ tags: ["marathon"], distance: 42.2 }), ["marathon", "road"]);
});

test("the primary race type prefers anything more specific than road", () => {
  assert.equal(RaceTypes.primary(["marathon", "road"]), "marathon");
  assert.equal(RaceTypes.primary(["backyard", "trail", "ultra"]), "backyard");
  assert.equal(RaceTypes.primary(["road"]), "road");
});

test("formats durations, clocks and paces", () => {
  assert.equal(Core.seconds("5h23m43s"), 19423);
  assert.equal(Core.seconds("1h28m32s"), 5312);
  assert.equal(Core.seconds("garbage"), 0);
  assert.equal(Core.clock(19423), "5:23:43");
  assert.equal(Core.pace(5312, 21.0975), "4:12 /km");
  assert.equal(Core.pace(0, 10), "-");
  assert.equal(Core.km(42.2), "42.2 km");
  assert.equal(Core.km(100), "100 km");
});

test("parses ranks from free-text positions", () => {
  assert.deepEqual(Core.rank("74 of 488 finishers (AG: 8 of 51)"), { place: 74, total: 488 });
  assert.deepEqual(Core.rank("3rd of 39 starters"), { place: 3, total: 39 });
  assert.equal(Core.rank(""), null);
});

test("groups editions of the same race by title without the year", () => {
  assert.equal(Core.seriesKey("Kullamannen by UTMB - 2025"), Core.seriesKey("Kullamannen by UTMB 2026"));
  assert.equal(Core.seriesName("Mors 100 Miles - 2026"), "Mors 100 Miles");
  const races = Core.prepareRaces([
    race({ title: "Mors 100 Miles - 2025", date: "2025-09-01" }),
    race({ title: "Mors 100 Miles - 2026", date: "2026-09-01" }),
    race({ title: "Other 2026", date: "2026-03-01" })
  ]);
  assert.deepEqual(Core.editionsOf(races, races[0]).map((r) => r.year), ["2025", "2026"]);
});

test("editions sharing a slug still get unique keys for deep links", () => {
  const races = Core.prepareRaces([
    race({ slug: "race_mors_100_miles", date: "2025-09-01" }),
    race({ slug: "race_mors_100_miles", date: "2026-09-01" })
  ]);
  assert.deepEqual(races.map((r) => r.key), ["2026-race_mors_100_miles", "2025-race_mors_100_miles"]);
});

test("pace uses the official half and marathon distances", () => {
  const [half, full, other] = Core.prepareRaces([
    race({ tags: ["halfmarathon"], distance: 21.3, date: "2025-01-01" }),
    race({ tags: ["marathon"], distance: 42.6, date: "2025-01-02" }),
    race({ distance: 10, date: "2025-01-03" })
  ]).reverse();
  assert.equal(half.paceKm, Core.HALF_KM);
  assert.equal(full.paceKm, Core.MARATHON_KM);
  assert.equal(other.paceKm, 10);
});

const sample = Core.prepareRaces([
  race({ title: "A 2025", date: "2025-01-10", distance: 21.1, duration: "1h30m00s", tags: ["race", "halfmarathon"], position: "10 of 100", elevation: 50 }),
  race({ title: "B 2025", date: "2025-01-20", distance: 21.1, duration: "1h25m00s", tags: ["race", "halfmarathon"], position: "5 of 100", elevation: 20 }),
  race({ title: "C 2026", date: "2026-03-05", distance: 53, duration: "5h00m00s", tags: ["race", "trailrunning"], position: "2 of 10", elevation: 900 }),
  race({ title: "D 2026", date: "2026-03-06", distance: 25, duration: "2h00m00s", tags: ["race", "relay", "halfmarathon"], position: "1 of 3" })
]);

test("summarizes a season", () => {
  const s = Core.summarize(Core.inYear(sample, "2026"));
  assert.equal(s.count, 2);
  assert.equal(s.km, 78);
  assert.equal(s.elevation, 900);
  assert.equal(s.ultra, 1);
  assert.equal(s.half, 1);
  assert.equal(s.longest.name, "C");
});

test("lists years newest first and sums volume per month and year", () => {
  assert.deepEqual(Core.years(sample), ["2026", "2025"]);
  const months = Core.monthlyVolume(Core.inYear(sample, "2025"));
  assert.equal(months.length, 12);
  assert.equal(months[0].km, 42.2);
  assert.equal(months[1].km, 0);
  assert.deepEqual(Core.yearlyVolume(sample).map((y) => [y.year, y.count]), [["2025", 2], ["2026", 2]]);
});

test("mix only reports the site's race types that occur", () => {
  const mix = Core.mix(sample);
  assert.deepEqual(mix.map((m) => m.type).sort(), ["halfmarathon", "road", "trail", "ultra"]);
  assert.equal(mix.find((m) => m.type === "road").count, 3);
});

test("personal records ignore relays", () => {
  const prs = Core.personalRecords(sample);
  assert.equal(prs.half.name, "B");
  assert.equal(prs.marathon, null);
  assert.equal(prs.longest.name, "C");
  assert.equal(prs.climb.name, "C");
});

test("best performances rank by finishing percentile and skip relays", () => {
  const best = Core.bestPerformances(sample, 2);
  assert.deepEqual(best.map((r) => r.name), ["B", "A"]);
  assert.equal(Core.topPercent(best[0]), 5);
});

test("sport split groups strength workouts and HYROX/HIIT and sorts by time", () => {
  const split = Core.sportSplit([
    { sport: "Run", moving: 1000, distance: 5000 },
    { sport: "WeightTraining", moving: 3000, distance: 0 },
    { sport: "Workout", moving: 600, distance: 0 },
    { sport: "HybridRacing", moving: 500, distance: 0 },
    { sport: "HighIntensityIntervalTraining", moving: 400, distance: 0 }
  ]);
  assert.deepEqual(split.map((g) => [g.label, g.secs, g.count]), [["Strength", 3600, 2], ["Running", 1000, 1], ["HYROX training", 900, 2]]);
});

test("decodePolyline decodes the reference encoded polyline", () => {
  const pts = Core.decodePolyline("_p~iF~ps|U_ulLnnqC_mqNvxq`@");
  assert.deepEqual(pts, [[38.5, -120.2], [40.7, -120.95], [43.252, -126.453]]);
  assert.deepEqual(Core.decodePolyline(""), []);
});
