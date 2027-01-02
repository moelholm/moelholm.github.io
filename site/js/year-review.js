// Year in review: running totals, peak weeks, races, best times and other sports for one calendar year.
// Pure data logic first; the browser part renders into a post that includes year_review.html.
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory(require("./platform-core.js"));
  else root.YearReview = factory(root.PlatformCore);
})(this, function (Core) {
  "use strict";

  // Fixed-time, multi-day and backyard events have no finish time to compare.
  var TIMED = /backyard|\b\d+\s*(?:h|hours?|timer|timers)\b|dages/i;
  var BANDS = [
    { key: "5k", label: "5K", min: 4.9, max: 5.3 },
    { key: "10k", label: "10K", min: 9.8, max: 10.5 },
    { key: "half", label: "Half marathon", type: "halfmarathon" },
    { key: "marathon", label: "Marathon", type: "marathon" },
    { key: "50k", label: "50K", min: 49, max: 55 },
    { key: "100k", label: "100K", min: 98, max: 105 },
    { key: "100m", label: "100 miles", min: 158, max: 175 }
  ];

  function isRun(a) { return Core.sportLabel(a.sport) === "Running"; }
  function yearOf(a) { return a.date.slice(0, 4); }
  function mondayOf(iso) { return Core.addDays(iso, -Core.weekday(iso)); }

  function dedupe(activities) {
    var seen = new Map();
    activities.forEach(function (a) { if (a.public !== false) seen.set(String(a.id), a); });
    return Array.from(seen.values());
  }

  function totals(runs) {
    return runs.reduce(function (t, a) {
      t.count++;
      t.km += (a.distance || 0) / 1000;
      t.secs += a.elapsed || 0;
      t.elevation += a.elevation || 0;
      return t;
    }, { count: 0, km: 0, secs: 0, elevation: 0 });
  }

  // Weeks run Monday to Sunday and belong to the year their Monday is in, so no week is split over two years.
  function weeks(runs, year, filter) {
    var by = new Map();
    runs.forEach(function (a) {
      if (filter && !filter(a)) return;
      var monday = mondayOf(a.date);
      if (monday.slice(0, 4) !== year) return;
      var w = by.get(monday) || { monday: monday, km: 0, secs: 0, elevation: 0, count: 0, races: [] };
      w.km += (a.distance || 0) / 1000;
      w.secs += a.elapsed || 0;
      w.elevation += a.elevation || 0;
      w.count++;
      if (a.run_type === "race") w.races.push(a);
      by.set(monday, w);
    });
    return Array.from(by.values()).sort(function (a, b) { return a.monday < b.monday ? -1 : 1; });
  }

  function peak(list) {
    return list.reduce(function (best, w) { return !best || w.km > best.km ? w : best; }, null);
  }

  // Days of the year covered so far, so a year in progress gets a fair weekly average.
  function daysCovered(year, today) {
    var first = year + "-01-01", last = year + "-12-31", end = today && today < last ? today : last;
    if (end < first) return 0;
    return Math.round((Date.parse(end) - Date.parse(first)) / 864e5) + 1;
  }

  // A day counts as active when a session was under way at any point of it, so an overnight race covers the next day too.
  function activeDays(activities, year) {
    var days = new Set();
    activities.forEach(function (a) {
      if (a.non_training === true) return;
      var start = Date.parse(a.date + "T" + (a.time || "00:00") + ":00Z"), last = new Date(start + Math.max((a.elapsed || 0) - 1, 0) * 1000).toISOString().slice(0, 10);
      for (var d = a.date; d <= last; d = Core.addDays(d, 1)) if (d.slice(0, 4) === year) days.add(d);
    });
    return days.size;
  }

  function training(all, year, today) {
    var activities = dedupe(all);
    var runs = activities.filter(function (a) { return isRun(a) && yearOf(a) === year; });
    var t = totals(runs), days = daysCovered(year, today);
    t.weeklyKm = days ? t.km / (days / 7) : 0;
    t.weeklySecs = days ? t.secs / (days / 7) : 0;

    var months = [];
    for (var m = 0; m < 12; m++) months.push({ month: m, km: 0, secs: 0, count: 0 });
    runs.forEach(function (a) {
      var row = months[Number(a.date.slice(5, 7)) - 1];
      row.km += (a.distance || 0) / 1000;
      row.secs += a.elapsed || 0;
      row.count++;
    });

    var allRuns = activities.filter(isRun);
    var weekList = weeks(allRuns, year);
    var peakWeek = peak(weekList);
    var peakTraining = peak(weeks(allRuns, year, function (a) { return a.run_type !== "race"; }));
    if (peakTraining && peakWeek && peakTraining.monday === peakWeek.monday && !peakWeek.races.length) peakTraining = null;

    var prepared = Core.prepareTraining(runs);
    var longest = runs.reduce(function (best, a) { return !best || a.distance > best.distance ? a : best; }, null);
    var longestTraining = runs.filter(function (a) { return a.run_type !== "race"; })
      .reduce(function (best, a) { return !best || a.distance > best.distance ? a : best; }, null);

    var otherActivities = activities.filter(function (a) { return yearOf(a) === year && !isRun(a) && a.non_training !== true; });
    var other = Core.sportSplit(otherActivities.map(function (a) { return Object.assign({}, a, { elapsed: a.elapsed || 0, distance: a.distance || 0 }); }));

    return {
      year: year, days: days, runs: t, months: months, weeks: weekList, peakWeek: peakWeek, peakTrainingWeek: peakTraining,
      runTypes: Core.runTypeSplit(prepared), longestRun: longest, longestTrainingRun: longestTraining,
      otherSports: other,
      activeDays: activeDays(activities, year)
    };
  }

  // Timed events are ranked by how far I got: kilometres for fixed-time races, completed yards for backyard ultras.
  var YARD_KM = 6.7056;
  var TIMED_BANDS = [
    { key: "6h", label: "6 hours", hours: 6 },
    { key: "12h", label: "12 hours", hours: 12 },
    { key: "24h", label: "24 hours", hours: 24 },
    { key: "48h", label: "48 hours", hours: 48 },
    { key: "backyard", label: "Backyard ultra", backyard: true }
  ];
  function yardsOf(r) {
    var m = /(\d+)\s*yards?\b/i.exec(r.title) || /\((\d+)\s*x\s/i.exec(r.title) || /\b(\d+)\s*hours?\b/i.exec(r.title);
    return m ? Number(m[1]) : Math.floor(r.distance / YARD_KM);
  }
  function timedBandOf(r) {
    if (r.relay || !TIMED.test(r.title) || /dages/i.test(r.title)) return null;
    if (/backyard/i.test(r.title)) return TIMED_BANDS[TIMED_BANDS.length - 1];
    var hours = null, re = /\b(\d+)\s*(?:h|hours?|timer|timers)\b/ig, m;
    while ((m = re.exec(r.title))) hours = Number(m[1]);
    return TIMED_BANDS.filter(function (b) { return b.hours === hours; })[0] || null;
  }
  function timedScore(r, band) { return band.backyard ? yardsOf(r) : r.distance; }
  function furthestIn(list, band) {
    return list.filter(function (r) { return timedBandOf(r) === band; })
      .sort(function (a, b) { return timedScore(b, band) - timedScore(a, band); })[0] || null;
  }
  function bestTimed(races, year) {
    var thisYear = races.filter(function (r) { return r.year === year; });
    var before = races.filter(function (r) { return r.year < year; });
    return TIMED_BANDS.map(function (band) {
      var best = furthestIn(thisYear, band);
      if (!best) return null;
      var previous = furthestIn(before, band);
      return { band: band, race: best, previous: previous, pb: !previous || timedScore(best, band) > timedScore(previous, band) };
    }).filter(Boolean);
  }

  function bandOf(r) {
    if (r.relay || !r.secs || TIMED.test(r.title)) return null;
    for (var i = 0; i < BANDS.length; i++) {
      var b = BANDS[i];
      if (b.type ? r.types.indexOf(b.type) > -1 : r.distance >= b.min && r.distance <= b.max) return b;
    }
    return null;
  }

  function fastestIn(list, band) {
    return list.filter(function (r) { return bandOf(r) === band; })
      .sort(function (a, b) { return a.secs - b.secs; })[0] || null;
  }

  // The year's fastest race per distance band, marked as a personal best when no earlier race in the band was faster.
  function bestTimes(races, year) {
    var thisYear = races.filter(function (r) { return r.year === year; });
    var before = races.filter(function (r) { return r.year < year; });
    return BANDS.map(function (band) {
      var best = fastestIn(thisYear, band);
      if (!best) return null;
      var previous = fastestIn(before, band);
      return { band: band, race: best, previous: previous, pb: !previous || best.secs < previous.secs };
    }).filter(Boolean);
  }

  function raceYear(races, year) {
    var list = Core.inYear(races, year).slice().sort(function (a, b) { return a.date < b.date ? -1 : 1; });
    var summary = Core.summarize(list);
    var solo = list.filter(function (r) { return !r.relay; });
    function most(key) { return solo.filter(function (r) { return r[key]; }).sort(function (a, b) { return b[key] - a[key]; })[0] || null; }
    var editions = list.map(function (r) {
      var earlier = Core.editionsOf(races, r).filter(function (e) { return e.date < r.date; });
      return earlier.length ? { race: r, previous: earlier[earlier.length - 1] } : null;
    }).filter(Boolean);
    return {
      list: list, summary: summary,
      trail: list.filter(function (r) { return r.types.indexOf("trail") > -1; }).length,
      road: list.filter(function (r) { return r.types.indexOf("road") > -1; }).length,
      longest: most("distance"), longestTime: most("secs"), climb: most("elevation"),
      bestPlacing: Core.bestPerformances(list, 1)[0] || null,
      topThree: list.filter(function (r) { return r.rank && r.rank.place <= 3; }),
      bestTimes: bestTimes(races, year), bestTimed: bestTimed(races, year), editions: editions
    };
  }

  function change(now, before) {
    if (!before) return null;
    return Math.round((now - before) / before * 100);
  }

  // Which monthly history files the year and its comparison year need.
  function historyMonths(available, year) {
    var from = (Number(year) - 1) + "-01", to = (Number(year) + 1) + "-01";
    return (available || []).filter(function (m) { return m >= from && m <= to; });
  }

  var api = { BANDS: BANDS, training: training, races: raceYear, bestTimes: bestTimes, bestTimed: bestTimed, bandOf: bandOf, timedBandOf: timedBandOf, yardsOf: yardsOf, change: change, historyMonths: historyMonths, daysCovered: daysCovered };
  if (typeof document === "undefined") return api;

  // Browser ---------------------------------------------------------------------------------------

  var MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  var LONG_MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

  function esc(v) { return window.PlatformCharts.esc(v); }
  function code(v) { return "<code>" + esc(v) + "</code>"; }
  function kmText(v) { return Core.fmt(v, 0) + "K"; }
  function hours(secs) { return Core.fmt(Math.round(secs / 3600), 0) + "h"; }
  function metres(v) { return Core.fmt(Math.round(v), 0) + "m"; }
  function dayText(iso) { var d = new Date(iso + "T00:00:00Z"); return d.getUTCDate() + " " + LONG_MONTHS[d.getUTCMonth()]; }
  function raceHref(r) { return r.url || "/races/#" + r.key; }
  function raceLink(r) { return '<a href="' + esc(raceHref(r)) + '">' + esc(r.name) + "</a>"; }
  function link(href, html) { return '<a href="' + esc(href) + '">' + html + "</a>"; }
  function trainingHref(params) { return "/training/?" + new URLSearchParams(params).toString(); }
  function yearHref(year, extra) { return trainingHref(Object.assign({ view: "year", date: year + "-01-01" }, extra || {})); }
  function monthHref(year, month) { return trainingHref({ date: year + "-" + String(month + 1).padStart(2, "0") + "-01", sport: "Running" }); }
  function weekHref(monday) { return trainingHref({ view: "week", date: monday, sport: "Running" }); }
  function activityHref(a) { return trainingHref({ date: a.date, activity: a.id }); }
  function racesHref(year, type) { return "/races/?" + new URLSearchParams(type ? { year: year, type: type } : { year: year }).toString(); }
  function pct(now, before) { var c = change(now, before); return (c >= 0 ? "+" : "") + c + "%"; }
  function fill(root, name, html) {
    var el = root.querySelector('[data-yr="' + name + '"]');
    if (el) el.innerHTML = html;
    return el;
  }
  function table(head, rows) {
    return '<div class="pf-tablewrap"><table class="table table-sm year-review__table"><thead><tr>' +
      head.map(function (h) { return "<th>" + h + "</th>"; }).join("") + "</tr></thead><tbody>" +
      rows.map(function (r) { return "<tr>" + r.map(function (c) { return "<td>" + c + "</td>"; }).join("") + "</tr>"; }).join("") +
      "</tbody></table></div>";
  }

  function renderNumbers(root, t, prev, year, partial) {
    var r = t.runs, p = prev && prev.runs.count ? prev.runs : null, prevYear = String(Number(year) - 1);
    fill(root, "numbers",
      "<p>" + (partial ? "So far in " : "In ") + esc(year) + " I ran " + link(yearHref(year, { sport: "Running" }), code(kmText(r.km))) + " over " + code(hours(r.secs)) +
      " with " + code(metres(r.elevation)) + " of elevation gain across " + link(yearHref(year, { sport: "Running" }), code(Core.fmt(r.count, 0) + " runs")) +
      ". That's an average of " + code(kmText(r.weeklyKm)) + " / " + code(Core.fmt(r.weeklySecs / 3600, 1) + "h") + " per week.</p>" +
      (p ? "<p>Compared with " + link(yearHref(prevYear, { sport: "Running" }), esc(prevYear)) + " (" + code(kmText(p.km)) + " / " + code(hours(p.secs)) + "), that's " +
        code(pct(r.km, p.km)) + " in distance and " + code(pct(r.secs, p.secs)) + " in time on feet.</p>" : "") +
      (t.activeDays >= t.days ? "<p>I was active " + link(yearHref(year), code("every single day")) + (partial ? " so far" : " of the year") + ", counting the nights that overnight races ran into.</p>"
        : "<p>I was active on " + link(yearHref(year), code(t.activeDays + " days")) + " of the year.</p>"));
  }

  function weekSentence(label, w) {
    var races = w.races.length ? " It included " + w.races.map(function (a) { return link(activityHref(a), esc(a.name)); }).join(" and ") + "." : "";
    return "<p>" + label + " was the week of " + link(weekHref(w.monday), code(dayText(w.monday))) + ": " + code(kmText(w.km)) + " over " + code(hours(w.secs)) +
      " and " + code(metres(w.elevation)) + " of elevation gain across " + code(w.count + (w.count === 1 ? " run" : " runs")) + "." + races + "</p>";
  }

  function renderVolume(root, t) {
    var best = t.months.reduce(function (b, m) { return m.km > b.km ? m : b; }, t.months[0]);
    var html = "<p>My biggest month was " + link(monthHref(t.year, best.month), esc(LONG_MONTHS[best.month])) + " with " + code(kmText(best.km)) + " over " + code(hours(best.secs)) + ".</p>";
    if (t.peakWeek) html += weekSentence("My peak week", t.peakWeek);
    if (t.peakTrainingWeek) html += weekSentence("Without races, my biggest training week", t.peakTrainingWeek);
    if (t.runTypes.length) {
      html += table(["Run type", "Runs", "Distance", "Time"], t.runTypes.map(function (g) {
        return [link(yearHref(t.year, { type: g.type }), esc(g.label)), code(g.count), code(kmText(g.km)), code(hours(g.secs))];
      }));
    }
    if (t.longestTrainingRun) {
      html += "<p>My longest training run was " + link(activityHref(t.longestTrainingRun), esc(t.longestTrainingRun.name)) + " on " + code(dayText(t.longestTrainingRun.date)) +
        " with " + code(Core.fmt(t.longestTrainingRun.distance / 1000, 1) + "K") + ".</p>";
    }
    fill(root, "volume", html);

    var monthChart = root.querySelector('[data-yr="months"]'), weekChart = root.querySelector('[data-yr="weeks"]');
    function draw() {
      if (monthChart) {
        window.PlatformCharts.bars(monthChart, t.months.map(function (m) {
          return { label: LONG_MONTHS[m.month], tick: MONTHS[m.month], value: Math.round(m.km), displayValue: kmText(m.km) + " · " + hours(m.secs), href: monthHref(t.year, m.month) };
        }), "km");
      }
      if (weekChart && t.weeks.length) {
        var all = [], jan1 = t.year + "-01-01", monday = Core.addDays(jan1, (7 - Core.weekday(jan1)) % 7), by = new Map(t.weeks.map(function (w) { return [w.monday, w]; }));
        while (monday.slice(0, 4) === t.year) {
          var w = by.get(monday);
          all.push({ label: "Week of " + dayText(monday), tick: all.length % 4 === 0 ? String(Core.isoWeek(monday).week) : "", value: w ? Math.round(w.km) : 0,
            displayValue: w ? kmText(w.km) + " · " + hours(w.secs) + " · " + w.count + " runs" : "Rest", href: w ? weekHref(monday) : null });
          monday = Core.addDays(monday, 7);
        }
        window.PlatformCharts.bars(weekChart, all, "km");
      }
    }
    draw();
    if (monthChart) window.PlatformCharts.onResize(monthChart, draw);
  }

  function renderRaces(root, y, year, prevRaces) {
    var s = y.summary;
    if (!s.count) { fill(root, "races", "<p>No races this year.</p>"); return; }
    var html = "<p>In " + esc(year) + " I completed " + link(racesHref(year), code(s.count + (s.count === 1 ? " race" : " races"))) + " totaling " + code(kmText(s.km)) +
      (s.elevation ? " with " + code(metres(s.elevation)) + " of elevation gain" : "") + " over " + code(hours(s.secs)) + " of racing. " +
      "The races were split between " + link(racesHref(year, "ultra"), code(s.ultra + " ultras")) + " (≥50km) and " + code((s.count - s.ultra) + " non-ultras") +
      ", as well as " + link(racesHref(year, "trail"), code(y.trail + " trail races")) + " and " + link(racesHref(year, "road"), code(y.road + " road races")) + ".";
    if (prevRaces && prevRaces.summary.count) html += " In " + esc(String(Number(year) - 1)) + " it was " + link(racesHref(String(Number(year) - 1)), code(prevRaces.summary.count + " races")) + " and " + code(kmText(prevRaces.summary.km)) + ".";
    html += "</p>" + table(["Date", "Race", "Distance", "Time", "Position"], y.list.map(function (r) {
      return ['<span class="year-review__nowrap">' + esc(dayText(r.date)) + "</span>", raceLink(r), code(Core.fmt(r.distance, 1) + "K"), r.secs ? code(Core.clock(r.secs)) : "", r.position ? esc(r.position) : ""];
    }));
    fill(root, "races", html);
  }

  // Timed events and editions over another distance compare on distance; the rest on finish time.
  function byDistance(then, now) { return TIMED.test(now.title) || !then.secs || !now.secs || Math.abs(now.distance - then.distance) >= 2; }
  function result(r, withDistance) {
    var km = Core.fmt(r.distance, 1) + "K";
    if (/backyard/i.test(r.title)) return timedResult(r, { backyard: true });
    if (TIMED.test(r.title) || !r.secs) return code(km);
    return code(Core.clock(r.secs) + (withDistance ? " · " + km : ""));
  }
  function shortClock(secs) { return Core.clock(secs).replace(/^0:/, "").replace(/^0(?=\d)/, ""); }
  function editionChange(then, now) {
    if (/backyard/i.test(now.title)) {
      var yards = yardsOf(now) - yardsOf(then);
      return yards === 0 ? "Same" : code((yards > 0 ? "+" : "−") + Math.abs(yards) + (Math.abs(yards) === 1 ? " yard" : " yards")) + (yards > 0 ? " further" : " shorter");
    }
    if (byDistance(then, now)) {
      var km = now.distance - then.distance;
      return Math.abs(km) < 0.05 ? "Same" : code((km > 0 ? "+" : "−") + Core.fmt(Math.abs(km), 1) + "K") + (km > 0 ? " further" : " shorter");
    }
    var secs = now.secs - then.secs;
    return secs === 0 ? "Same" : code(shortClock(Math.abs(secs))) + (secs < 0 ? " faster" : " slower");
  }
  function renderHighlights(root, y) {
    var items = [];
    if (y.longest) items.push("Longest race: " + raceLink(y.longest) + " with " + code(Core.fmt(y.longest.distance, 1) + "K"));
    if (y.longestTime && y.longestTime !== y.longest) items.push("Longest time on feet: " + raceLink(y.longestTime) + " with " + code(Core.clock(y.longestTime.secs)));
    else if (y.longest && y.longest.secs) items[items.length - 1] += " in " + code(Core.clock(y.longest.secs));
    if (y.climb) items.push("Most elevation gain: " + raceLink(y.climb) + " with " + code(metres(y.climb.elevation)));
    if (y.bestPlacing) items.push("Best placing: " + raceLink(y.bestPlacing) + " with " + code(y.bestPlacing.position) + " (top " + Core.topPercent(y.bestPlacing) + "%)");
    if (y.topThree.length) items.push("Top-3 finishes: " + y.topThree.map(function (r) { return raceLink(r) + " (" + esc(r.position) + ")"; }).join(", "));
    var html = items.length ? "<ul>" + items.map(function (i) { return "<li>" + i + "</li>"; }).join("") + "</ul>" : "";
    if (y.editions.length) {
      html += "<p>Races I have run before, compared with the last time:</p>" + table(["Race", "Last time", "Then", "Now", "Change"], y.editions.map(function (e) {
        var both = byDistance(e.previous, e.race);
        return [raceLink(e.race), link(raceHref(e.previous), esc(e.previous.year)), result(e.previous, both), result(e.race, both), editionChange(e.previous, e.race)];
      }));
    }
    fill(root, "highlights", html || "<p>No race highlights this year.</p>");
  }

  function timedResult(r, band) {
    if (!band.backyard) return code(Core.fmt(r.distance, 1) + "K");
    var yards = yardsOf(r);
    return code(yards + (yards === 1 ? " yard" : " yards") + " · " + Core.fmt(yards * YARD_KM, 1) + "K");
  }
  function renderBestTimes(root, y) {
    if (!y.bestTimes.length && !y.bestTimed.length) { fill(root, "best-times", "<p>No races over a standard distance or time this year.</p>"); return; }
    var html = "";
    if (y.bestTimes.length) {
      html += "<p>My fastest race per distance this year. 🏆 marks a personal best across all my races.</p>" +
        table(["Distance", "Time", "Pace", "Race", "Previous best"], y.bestTimes.map(function (b) {
          var r = b.race;
          return [esc(b.band.label) + (b.pb ? " 🏆" : ""), code(Core.clock(r.secs)), code(Core.pace(r.secs, r.paceKm)), raceLink(r),
            b.previous ? code(Core.clock(b.previous.secs)) + " (" + link(raceHref(b.previous), esc(b.previous.year)) + ")" : "First"];
        }));
    }
    if (y.bestTimed.length) {
      html += "<p>In the timed events it's about how far I got. 🏆 marks my furthest in that format.</p>" +
        table(["Event", "Result", "Race", "Previous best"], y.bestTimed.map(function (b) {
          return [esc(b.band.label) + (b.pb ? " 🏆" : ""), timedResult(b.race, b.band), raceLink(b.race),
            b.previous ? timedResult(b.previous, b.band) + " (" + link(raceHref(b.previous), esc(b.previous.year)) + ")" : "First"];
        }));
    }
    fill(root, "best-times", html);
  }


  function renderOther(root, t) {
    if (!t.otherSports.length) { fill(root, "other", "<p>Running only this year.</p>"); return; }
    var total = t.otherSports.reduce(function (s, g) { return s + g.secs; }, 0);
    var html = "<p>Besides running I logged " + code(hours(total)) + " of other training:</p>" +
      table(["Sport", "Sessions", "Time", "Distance"], t.otherSports.map(function (g) {
        return [link(yearHref(t.year, { sport: g.label }), esc(g.label)), code(g.count), code(Core.hoursMinutes(g.secs)), g.km >= 1 ? code(kmText(g.km)) : ""];
      }));
    fill(root, "other", html);
  }

  function init() {
    var root = document.querySelector("[data-year-review]");
    var raceData = document.getElementById("platform-data"), own = document.getElementById("year-review-data");
    if (!root || !raceData || !own || !window.PlatformCharts) return;
    var data = JSON.parse(own.textContent), year = String(data.year), prevYear = String(Number(year) - 1);
    var today = new Date().toISOString().slice(0, 10), partial = today < year + "-12-31";
    var races = Core.prepareRaces(JSON.parse(raceData.textContent).races);
    var yRaces = raceYear(races, year);
    renderRaces(root, yRaces, year, raceYear(races, prevYear));
    renderHighlights(root, yRaces);
    renderBestTimes(root, yRaces);

    var months = historyMonths(data.archiveMonths, year);
    Promise.all(months.map(function (m) {
      return fetch("/training/history/" + m + ".json").then(function (res) {
        if (!res.ok) throw new Error("History unavailable");
        return res.json();
      });
    })).then(function (parts) {
      var activities = [].concat.apply([], parts).concat(data.activities);
      var t = training(activities, year, today), prev = training(activities, prevYear, today);
      renderNumbers(root, t, prev, year, partial);
      renderVolume(root, t);
      renderOther(root, t);
    }).catch(function () {
      root.querySelectorAll("[data-yr-training]").forEach(function (el) { el.innerHTML = "<p>Training data could not be loaded.</p>"; });
    });
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
  else init();
  return api;
});
