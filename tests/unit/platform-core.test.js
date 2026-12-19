const test = require("node:test");
const assert = require("node:assert/strict");
const RaceTypes = require("../../site/js/race-types.js");
const Core = require("../../site/js/platform-core.js");
const Story = require("../../site/js/race-story.js");

test("race stories distinguish official and chip times, finishers, starters and shared placings", () => {
  const result = Story.parse("Official time: 1:29:20\r\nResult: 605 of 11.643 finishers*\r\n\r\nA great day!");
  assert.equal(result.time.label, "Official time");
  assert.equal(result.time.value, "1:29:20");
  assert.equal(result.position.total, 11643);
  assert.equal(result.notes, "A great day!");
  const chip = Story.parse("Result: 51 (610 signed up, 505 participants)\nChip time: 1:35:43");
  assert.equal(chip.time.label, "Chip time");
  assert.equal(chip.position.total, 505);
  assert.equal(chip.position.label, "participants");
  assert.equal(Story.parse("Position: 4 (shared with 2 others) of 30*").position.label, "shared");
  assert.equal(Story.parse("🏃 Race result: 161/678 (15th in my age group)").position.place, 161);
  assert.equal(Story.parse("Result: 13#163 starters*").position.label, "starters");
});

test("labelled finish times use the same H:MM:SS clock as written race reports", () => {
  for (const [line, clock, label] of [
    ["Official Time: 20:33", "0:20:33"], ["Official Time: 20:09*", "0:20:09"],
    ["Official: 1:26:57", "1:26:57"], ["Official time: 3h23m02s", "3:23:02"],
    ["Official Time: 18h 47m 44s", "18:47:44"], ["Official time: 18h11m", "18:11:00"],
    ["Official time: 26h", "26:00:00"], ["Official time: 40m42s", "0:40:42"],
    ["Chip time: 1:35:43", "1:35:43", "Chip time"],
    ["Time: 5h 23m 43s", "5:23:43", "Race time"], ["Result: 17h47m18s", "17:47:18", "Race time"]
  ]) {
    const { time } = Story.parse(line);
    assert.equal(time.value, clock, line);
    assert.equal(time.label, label || "Official time", line);
  }
});

test("a placing can be followed by a personal aside, explanation or another sentence", () => {
  for (const [text, place, total] of [
    ["Result*: 19/34 (Bo does not agree 😂)", 19, 34],
    ["🤠👏🏻 Position: 12#122 (11 ran further/faster ish). Link to results at the bottom…", 12, 122],
    ["Result: 31 of 146 finishers*. Wonderful trails. Icy ❄️", 31, 146],
    ["Result: 13#58 - Very satisfied 💪🏻🤠👌🏼🏃🏽💨", 13, 58],
    ["Vejrhøj Endure Trail. First 32K (one loop) 😎. Came in 4th of 16 runners 🥳", 4, 16],
    ["I finished 2nd out of 52 finishers.", 2, 52]
  ]) {
    const result = Story.parse(text);
    assert.equal(result.position.place, place, text);
    assert.equal(result.position.total, total, text);
    assert.equal(result.notes, text);
    assert.equal(result.time, null);
  }
});

test("ambiguous race notes stay verbatim rather than becoming official results", () => {
  for (const text of ["Result: 3/4/5? of 49 ish", "Result*: 3/16 (teams)", "Result*: 19/34 (estimated)", "Time: 1:29:20",
    "Result: 19/34 (estimated age group)", "Position: 3 of 16 - teams (male)", "Result: 19/34 - does not agree",
    "Started at 09:00 and finished at 15:00", "First half (1h30m07s)", "Official time: 1h62m", "Official distance: 194K",
    "I think I came in first?", "She came in 4th of 16 runners", "Came in 4th of 16 runners?", "We finished 3rd of 10 teams",
    "Result: 21 Hours/Yards (DNF on 22nd)", "Position: 3 # 16 Finisher Teams (Male)", "Position: 8 of 7",
    "Position: 1 of 15\nPosition: 3 of 25", "Official time: 1:60:99", "Chip time: 20:10\nOfficial time: 20:11"]) {
    assert.deepEqual(Story.parse(text), { time: null, position: null, notes: text });
  }
});

test("hybrid weeks count elapsed time once, clip partial weeks and keep rest weeks", () => {
  const sessions = [
    ["2026-11-30", "run"], ["2026-12-01", "trail_run"], ["2026-12-02", "virtual_run"],
    ["2026-12-03", "strength", "HYROX HIIT"], ["2026-12-04", "workout"], ["2026-12-05", "hiit"],
    ["2026-12-06", "hyrox"], ["2026-12-06", "workout", "WOD 🏋️"], ["2026-12-07", "ride"],
    ["2026-12-14", "run"], ["2026-12-15", "strength"]
  ].map(([date, sport, name]) => ({ date, sport, name, moving: 600, elapsed: 900 }));
  assert.deepEqual(Core.hybridVolume(sessions, "2026-12-01", "2026-12-14", false), [
    { start: "2026-11-30", running: 1800, strength: 2700, conditioning: 1800 },
    { start: "2026-12-07", running: 0, strength: 0, conditioning: 0 },
    { start: "2026-12-14", running: 900, strength: 0, conditioning: 0 }
  ]);
});

test("run highlights distinguish distance, elapsed time, climbing and Monday-based week totals", () => {
  const runs = [
    { id: "a", date: "2026-12-01", distance: 25000, moving: 4000, elapsed: 6000, elevation: 80 },
    { id: "b", date: "2026-12-07", distance: 12000, moving: 5000, elapsed: 5100, elevation: 50 },
    { id: "c", date: "2026-12-09", distance: 15000, moving: 3000, elevation: 400 },
    { id: "d", date: "2026-12-31", distance: 30000, moving: 4000, elevation: 60 }
  ];
  const best = Core.runHighlights(runs, { from: "2026-12-01", to: "2026-12-31" }, "2027-01-10");
  assert.deepEqual([best.distance.id, best.elapsed.id, best.elevation.id], ["d", "a", "c"]);
  assert.equal(best.week.date, "2026-12-07");
  assert.equal(best.week.value, 27000);
  assert.equal(Core.runHighlights(runs).week.value, 30000);
  assert.equal(Core.runHighlights(runs.slice(0, 3), { from: "2026-12-07", to: "2026-12-09" }, "2026-12-09").week.value, 27000);
  assert.deepEqual(Core.runHighlights([]), {});
});

test("training split times use minutes and carry rounded minutes into hours", () => {
  assert.equal(Core.hoursMinutes(720), "12 min");
  assert.equal(Core.hoursMinutes(4500), "1 h 15 min");
  assert.equal(Core.hoursMinutes(3599), "1 h");
  assert.equal(Core.hoursMinutes(42), "42 sec");
});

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

test("links editions only through an explicit race series", () => {
  assert.equal(Core.seriesName("Mors 100 Miles - 2026"), "Mors 100 Miles");
  const races = Core.prepareRaces([
    race({ title: "Mors 100 Miles - 2025", slug: "a", date: "2025-09-01", series: "mors-100-miles" }),
    race({ title: "Mors 100 Miles - 2026", slug: "b", date: "2026-09-01", series: "mors-100-miles" }),
    race({ title: "Kullamannen by UTMB 2025", slug: "c", date: "2025-11-01" }),
    race({ title: "Kullamannen by UTMB 2026", slug: "d", date: "2026-11-01" })
  ]);
  const by = (t) => races.find((r) => r.title === t);
  assert.deepEqual(Core.editionsOf(races, by("Mors 100 Miles - 2025")).map((r) => r.year), ["2025", "2026"]);
  assert.deepEqual(Core.editionsOf(races, by("Kullamannen by UTMB 2026")).map((r) => r.year), ["2026"]);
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
    { sport: "run", elapsed: 1000, moving: 700, distance: 5000 },
    { sport: "strength", elapsed: 3000, distance: 0 },
    { sport: "workout", elapsed: 600, distance: 0 },
    { sport: "hyrox", elapsed: 500, distance: 0 },
    { sport: "hiit", elapsed: 400, distance: 0 },
    { sport: "gravel_ride", elapsed: 300, distance: 9000 }
  ]);
  assert.deepEqual(split.map((g) => [g.label, g.secs, g.count]),
    [["Strength", 3600, 2], ["Running", 1000, 1], ["Conditioning (HYROX)", 900, 2], ["Gravel ride", 300, 1]]);
});

test("minor sports fold into Other only when at least two would", () => {
  const rows = ["run", "strength", "ride", "hike", "walk"].map((sport, i) => ({ sport, elapsed: 1000 - i * 100, distance: 1000 }));
  const folded = Core.sportGroups(rows, 3);
  assert.deepEqual(folded.parts.map((g) => [g.label, g.secs, g.count]),
    [["Running", 1000, 1], ["Strength", 900, 1], ["Ride", 800, 1], ["Other", 1300, 2]]);
  assert.deepEqual(folded.other, ["Hiking", "Walk"]);
  assert.deepEqual(Core.sportGroups(rows.slice(0, 4), 3).parts.map((g) => g.label), ["Running", "Strength", "Ride", "Hiking"]);
  assert.deepEqual(Core.sportGroups(rows.slice(3), 3, folded.other).parts.map((g) => [g.label, g.count]), [["Other", 2]]);
});

test("ISO week numbers follow the week's Thursday across year ends", () => {
  assert.deepEqual(Core.isoWeek("2026-12-09"), { year: 2026, week: 50 });
  assert.deepEqual(Core.isoWeek("2025-12-29"), { year: 2026, week: 1 });
  assert.deepEqual(Core.isoWeek("2027-01-03"), { year: 2026, week: 53 });
  assert.deepEqual(Core.isoWeek("2025-01-05"), { year: 2025, week: 1 });
});

test("decodePolyline decodes the reference encoded polyline", () => {
  const pts = Core.decodePolyline("_p~iF~ps|U_ulLnnqC_mqNvxq`@");
  assert.deepEqual(pts, [[38.5, -120.2], [40.7, -120.95], [43.252, -126.453]]);
  assert.deepEqual(Core.decodePolyline(""), []);
});

function run(overrides) {
  return Object.assign({ name: "Morning Run", sport: "run", date: "2026-12-07", distance: 8000, elevation: 10, moving: 1200, elapsed: 2400 }, overrides);
}

test("run types: the source's own type first, then race days, the name and the distance", () => {
  const races = { "2026-10-24": true };
  assert.equal(Core.runType(run({ run_type: "workout", name: "Easy" }), races), "workout");
  assert.equal(Core.runType(run({ run_type: "long" }), races), "long");
  assert.equal(Core.runType(run({ date: "2026-10-24" }), races), "race");
  assert.equal(Core.runType(run({ name: "Morning Run | Long Run | 26K Progressive Long Run" }), races), "long");
  assert.equal(Core.runType(run({ name: "Afternoon Run | Intervals | 4 x 800m" }), races), "workout");
  assert.equal(Core.runType(run({ name: "Lunch Run | 6K Tempo" }), races), "workout");
  assert.equal(Core.runType(run({ name: "Afternoon Run | 5 x Strides" }), races), "easy");
  assert.equal(Core.runType(run({ distance: 21000 }), races), "long");
  assert.equal(Core.runType(run({ sport: "trail_run" }), races), "easy");
  assert.equal(Core.runType(run({ sport: "strength" }), races), "");
});

test("training is prepared with sport group and run type, and summed per Monday-based week", () => {
  const list = Core.prepareTraining([
    run({ date: "2026-12-07", distance: 10000, elapsed: 3600 }),
    run({ date: "2026-12-06", distance: 30000, elapsed: 10800 }),
    run({ date: "2026-11-30", sport: "hiit", distance: 0, elapsed: 1800 }),
    run({ date: "2026-11-01", distance: 5000 })
  ], [{ date: "2026-12-06" }]);
  assert.deepEqual(list.map((a) => a.group + "/" + a.runType), ["Running/easy", "Running/race", "Conditioning (HYROX)/", "Running/easy"]);
  assert.deepEqual(Core.weeklyVolume(list, 2, "2026-12-09"), [
    { start: "2026-11-30", secs: 12600, km: 30, count: 2 },
    { start: "2026-12-07", secs: 3600, km: 10, count: 1 }
  ]);
  const s = Core.trainingSummary(list);
  assert.equal(s.secs, 18600);
  assert.equal(s.longestRun.distance, 30000);
  assert.deepEqual(Core.runTypeSplit(list).map((g) => g.type + ":" + g.count), ["easy:2", "race:1"]);
});

test("time ranges: Monday-based weeks, calendar months and stepping between them", () => {
  assert.deepEqual(Core.rangeOf("week", "2026-12-09"), { from: "2026-12-07", to: "2026-12-13" });
  assert.deepEqual(Core.rangeOf("week", "2026-12-07"), { from: "2026-12-07", to: "2026-12-13" });
  assert.deepEqual(Core.rangeOf("month", "2026-02-15"), { from: "2026-02-01", to: "2026-02-28" });
  assert.deepEqual(Core.rangeOf("month", "2026-12-31"), { from: "2026-12-01", to: "2026-12-31" });
  assert.deepEqual(Core.rangeOf("all", "2026-12-11"), { from: "2026-06-12", to: "2026-12-11" });
  assert.equal(Core.shiftAnchor("week", "2026-12-09", -1), "2026-12-06");
  assert.equal(Core.shiftAnchor("month", "2026-12-09", -1), "2026-11-30");
  assert.equal(Core.shiftAnchor("month", "2026-11-09", 1), "2026-12-01");
});

test("daily volume covers every day of the range", () => {
  const days = Core.dailyVolume([run({ date: "2026-12-08", distance: 5000, moving: 1500 }), run({ date: "2026-12-20" })], "2026-12-07", "2026-12-09");
  assert.deepEqual(days.map((d) => d.date + ":" + d.count), ["2026-12-07:0", "2026-12-08:1", "2026-12-09:0"]);
  assert.equal(days[1].km, 5);
  assert.equal(days[1].secs, 2400);
});

test("historical navigation clamps anchors and includes empty calendar months", () => {
  const today = "2026-03-08";
  assert.equal(Core.trainingAnchor("2024-12-20", today, "2019-01-01"), "2024-12-20");
  assert.equal(Core.trainingAnchor("2018-12-20", today, "2019-01-01"), "2019-01-01");
  assert.equal(Core.trainingAnchor("2026-02-31", today), today);
  assert.equal(Core.trainingAnchor("2030-07-01", today), today);
  assert.deepEqual(Core.rangeOf("year", today), { from: "2026-01-01", to: "2026-12-31" });
  const rows = Core.monthlyTraining(["2024-12-31", "2025-01-01", "2025-03-05", "2025-03-09"].map(date => run({ date })), "2025-01-01", "2025-03-08");
  assert.deepEqual(rows.map(m => [m.start, m.count, m.km]), [["2025-01-01", 1, 8], ["2025-02-01", 0, 0], ["2025-03-01", 1, 8]]);
  assert.deepEqual(rows.map(m => m.secs), [2400, 0, 2400]);
});

test("pager keeps the first, current and last pages and collapses the rest", () => {
  assert.deepEqual(Core.pageWindow(1, 23), [1, 2, null, 22, 23]);
  assert.deepEqual(Core.pageWindow(10, 23), [1, 2, null, 9, 10, 11, null, 22, 23]);
  assert.deepEqual(Core.pageWindow(4, 6), [1, 2, 3, 4, 5, 6]);
});
