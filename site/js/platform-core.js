// Pure data logic for the dashboard and races pages (no DOM access).
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory(require("./race-types.js"));
  else root.PlatformCore = factory(root.RaceTypes);
})(this, function (RaceTypes) {
  "use strict";

  var HALF_KM = 21.0975;
  var MARATHON_KM = 42.195;
  var CONDITIONING = "Conditioning (HYROX)";
  var SPORT_LABELS = { run: "Running", trail_run: "Running", virtual_run: "Running", hyrox: CONDITIONING, hiit: CONDITIONING, swim: "Swimming", hike: "Hiking", strength: "Strength", workout: "Strength" };
  var RUN_TYPES = { easy: "Easy run", long: "Long run", workout: "Workout", race: "Race" };
  var LONG_RUN_M = 18000;
  var WORKOUT_NAME = /tempo|interval|repeat|progressi|fartlek|threshold|compromised|\d+\s*x\s*(?!strides)\d/i;

  function num(value) {
    var n = Number(value);
    return isFinite(n) ? n : 0;
  }

  function fmt(value, decimals) {
    return Number(value).toLocaleString("en-US", { minimumFractionDigits: decimals || 0, maximumFractionDigits: decimals || 0 });
  }

  function km(value) {
    return fmt(value, value % 1 ? 1 : 0) + " km";
  }

  function seconds(duration) {
    var m = /^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s)?$/i.exec(String(duration || "").trim());
    return m ? num(m[1]) * 3600 + num(m[2]) * 60 + num(m[3]) : 0;
  }

  function clock(secs) {
    var h = Math.floor(secs / 3600);
    var m = Math.floor((secs % 3600) / 60);
    var s = Math.round(secs % 60);
    if (s === 60) { s = 0; m += 1; }
    return h + ":" + (m < 10 ? "0" : "") + m + ":" + (s < 10 ? "0" : "") + s;
  }

  function hoursMinutes(secs) {
    if (secs > 0 && secs < 60) return Math.round(secs) + " sec";
    var minutes = Math.round(secs / 60);
    if (minutes < 60) return minutes + " min";
    return Math.floor(minutes / 60) + " h" + (minutes % 60 ? " " + minutes % 60 + " min" : "");
  }

  function pace(secs, distanceKm) {
    if (!secs || !distanceKm) return "-";
    var perKm = secs / distanceKm;
    var m = Math.floor(perKm / 60);
    var s = Math.round(perKm % 60);
    if (s === 60) { m += 1; s = 0; }
    return m + ":" + (s < 10 ? "0" : "") + s + " /km";
  }

  function rank(position) {
    var m = /(\d+)(?:st|nd|rd|th)?\s+of\s+(\d+)/i.exec(position || "");
    return m ? { place: num(m[1]), total: num(m[2]) } : null;
  }

  function topPercent(r) {
    return Math.max(1, Math.round((r.rank.place / r.rank.total) * 100));
  }

  function seriesName(title) {
    return title.replace(/\s*[-|]?\s*\b20\d\d\b\s*/g, " ").replace(/\s[-|]\s*$/, "").trim();
  }

  function garminUrl(url) {
    return /^https:\/\/connect\.garmin\.com\/modern\/activity\/[1-9]\d*$/.test(url) ? url : "";
  }

  function prepareRace(raw) {
    var r = Object.assign({}, raw);
    r.distance = num(r.distance);
    r.elevation = r.elevation === "" || r.elevation == null ? null : num(r.elevation);
    r.secs = seconds(r.duration);
    r.year = r.date.slice(0, 4);
    r.key = r.year + "-" + r.slug;  // slugs repeat across editions
    r.rank = rank(r.position);
    r.relay = r.tags.indexOf("relay") > -1;
    r.types = RaceTypes.of(r);
    r.paceKm = r.types.indexOf("marathon") > -1 ? MARATHON_KM : r.types.indexOf("halfmarathon") > -1 ? HALF_KM : r.distance;
    // Editions are linked only through _data/race_series.yml.
    r.series = r.series || r.key;
    r.name = seriesName(r.title);
    // Activity photos carry a thumbnail and a full-size URL; report photos are plain paths.
    r.photos = (r.photos || []).map(function (p) { return typeof p === "string" ? { thumb: p, url: p } : p; });
    r.cover = r.photos.length ? r.photos[0].thumb : "";
    return r;
  }

  function prepareRaces(rawRaces) {
    return rawRaces.map(prepareRace).sort(function (a, b) { return a.date < b.date ? 1 : -1; });
  }

  function years(races) {
    var seen = {};
    races.forEach(function (r) { seen[r.year] = true; });
    return Object.keys(seen).sort().reverse();
  }

  function inYear(races, year) {
    return races.filter(function (r) { return r.year === year; });
  }

  function summarize(list) {
    var s = { count: list.length, km: 0, secs: 0, elevation: 0, ultra: 0, marathon: 0, half: 0, longest: null };
    list.forEach(function (r) {
      s.km += r.distance;
      s.secs += r.secs;
      s.elevation += r.elevation || 0;
      if (r.types.indexOf("ultra") > -1) s.ultra++;
      if (r.types.indexOf("marathon") > -1) s.marathon++;
      if (r.types.indexOf("halfmarathon") > -1) s.half++;
      if (!s.longest || r.distance > s.longest.distance) s.longest = r;
    });
    return s;
  }

  function monthlyVolume(list) {
    var months = [];
    for (var i = 0; i < 12; i++) months.push({ month: i, km: 0, races: [] });
    list.forEach(function (r) {
      var m = months[num(r.date.slice(5, 7)) - 1];
      m.km += r.distance;
      m.races.push(r);
    });
    return months;
  }

  function yearlyVolume(races) {
    return years(races).reverse().map(function (y) {
      var s = summarize(inYear(races, y));
      return { year: y, km: s.km, count: s.count };
    });
  }

  // How the season splits over the site's race types; a race may count in several.
  function mix(list) {
    return Object.keys(RaceTypes.LABELS).map(function (type) {
      var matches = list.filter(function (r) { return r.types.indexOf(type) > -1; });
      return { type: type, label: RaceTypes.LABELS[type], count: matches.length, km: summarize(matches).km };
    }).filter(function (m) { return m.count; }).sort(function (a, b) { return b.count - a.count; });
  }

  function fastest(races, type) {
    return races.filter(function (r) { return !r.relay && r.secs && r.types.indexOf(type) > -1; })
      .sort(function (a, b) { return a.secs - b.secs; })[0] || null;
  }

  function personalRecords(races) {
    var solo = races.filter(function (r) { return !r.relay; });
    function max(key) {
      return solo.filter(function (r) { return r[key]; }).sort(function (a, b) { return b[key] - a[key]; })[0] || null;
    }
    return { half: fastest(races, "halfmarathon"), marathon: fastest(races, "marathon"), longest: max("distance"), climb: max("elevation") };
  }

  function bestPerformances(list, limit) {
    return list.filter(function (r) { return r.rank && !r.relay; })
      .sort(function (a, b) { return a.rank.place / a.rank.total - b.rank.place / b.rank.total; })
      .slice(0, limit);
  }

  function sportSplit(activities) {
    var by = {};
    activities.forEach(function (a) {
      var label = sportLabel(a.sport);
      var g = by[label] = by[label] || { label: label, secs: 0, km: 0, count: 0 };
      g.secs += a.elapsed;
      g.km += a.distance / 1000;
      g.count++;
    });
    return Object.keys(by).map(function (k) { return by[k]; }).sort(function (a, b) { return b.secs - a.secs; });
  }

  // The biggest sports by time; the rest fold into one "Other" part once there are at least two of them.
  // Pass `other` (labels) to fold a fixed set instead, so the group means the same in every period.
  var OTHER = "Other";
  function sportGroups(activities, max, other) {
    var split = sportSplit(activities);
    if (!other) other = split.length > max + 1 ? split.slice(max).map(function (g) { return g.label; }) : [];
    var parts = split.filter(function (g) { return other.indexOf(g.label) < 0; });
    var rest = split.filter(function (g) { return other.indexOf(g.label) > -1; });
    if (rest.length) {
      parts.push(rest.reduce(function (o, g) { o.secs += g.secs; o.km += g.km; o.count += g.count; return o; },
        { label: OTHER, secs: 0, km: 0, count: 0 }));
    }
    return { parts: parts, other: other };
  }

  // Training ---------------------------------------------------------------------------------------

  // Neutral sport names from the activity model; unknown ones read as words ("gravel_ride" -> "Gravel ride").
  function sportLabel(sport) {
    var s = String(sport || "");
    return SPORT_LABELS[s] || (s.charAt(0).toUpperCase() + s.slice(1)).replace(/_/g, " ");
  }

  // The source's run type when set, else a race on a race day, else the name ("Tempo", "Long Run"), else the distance.
  function runType(a, raceDates) {
    if (sportLabel(a.sport) !== "Running") return "";
    if (a.run_type) return a.run_type;
    if (raceDates && raceDates[a.date]) return "race";
    if (/long run/i.test(a.name)) return "long";
    if (WORKOUT_NAME.test(a.name)) return "workout";
    return a.distance >= LONG_RUN_M ? "long" : "easy";
  }

  function prepareTraining(activities, races) {
    var raceDates = {};
    (races || []).forEach(function (r) { raceDates[r.date] = true; });
    return activities.map(function (raw) {
      var a = Object.assign({}, raw);
      a.group = sportLabel(a.sport);
      a.runType = runType(a, raceDates);
      a.km = a.distance / 1000;
      return a;
    });
  }

  function isoDate(d) { return d.toISOString().slice(0, 10); }
  function runHighlights(runs, period, today) {
    var best = {}, weeks = new Map();
    function consider(key, value, date, id) {
      var prev = best[key];
      if (value > 0 && (!prev || value > prev.value || (value === prev.value && date > prev.date))) {
        best[key] = { value: value, date: date, id: id };
      }
    }
    runs.forEach(function (a) {
      ["distance", "elapsed", "elevation"].forEach(function (key) { consider(key, a[key], a.date, a.id); });
      var monday = addDays(a.date, -weekday(a.date));
      weeks.set(monday, (weeks.get(monday) || 0) + a.distance);
    });
    weeks.forEach(function (metres, monday) {
      // Do not rank a clipped week against full weeks. The current week can count to date.
      if (!period || (monday >= period.from && (addDays(monday, 6) <= period.to || today <= period.to))) {
        consider("week", metres, monday);
      }
    });
    return best;
  }
  function addDays(iso, n) { return isoDate(new Date(Date.parse(iso + "T00:00:00Z") + n * 86400000)); }
  function weekday(iso) { return (new Date(iso + "T00:00:00Z").getUTCDay() + 6) % 7; }  // Monday = 0

  // ISO 8601 week number: Monday-based weeks, week 1 holds the year's first Thursday.
  function isoWeek(iso) {
    var thursday = addDays(iso, 3 - weekday(iso)), year = thursday.slice(0, 4);
    return { year: Number(year), week: Math.floor((Date.parse(thursday) - Date.parse(year + "-01-01")) / 864e5 / 7) + 1 };
  }

  function trainingAnchor(iso, today, start) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(iso)) return today;
    var ms = Date.parse(iso + "T00:00:00Z");
    if (!Number.isFinite(ms) || isoDate(new Date(ms)) !== iso) return today;
    return iso < start ? start : iso > today ? today : iso;
  }

  function rangeOf(view, anchor) {
    if (view === "year") return { from: anchor.slice(0, 4) + "-01-01", to: anchor.slice(0, 4) + "-12-31" };
    if (view === "week") { var from = addDays(anchor, -weekday(anchor)); return { from: from, to: addDays(from, 6) }; }
    if (view === "month") {
      var first = anchor.slice(0, 8) + "01";
      return { from: first, to: addDays(addDays(first, 31).slice(0, 8) + "01", -1) };
    }
    return { from: addDays(anchor, -182), to: anchor };
  }

  // The same kind of range just before (dir -1) or after (dir 1) the one around `anchor`.
  function shiftAnchor(view, anchor, dir) {
    if (view === "all") return addDays(anchor, dir * 183);
    var r = rangeOf(view, anchor);
    return dir < 0 ? addDays(r.from, -1) : addDays(r.to, 1);
  }

  function dailyVolume(list, from, to) {
    var days = [], index = {};
    for (var d = from; d <= to; d = addDays(d, 1)) { index[d] = days.length; days.push({ date: d, secs: 0, km: 0, count: 0 }); }
    list.forEach(function (a) {
      var day = days[index[a.date]];
      if (day) { day.secs += a.elapsed; day.km += a.distance / 1000; day.count++; }
    });
    return days;
  }

  function monthlyTraining(list, from, to) {
    var months = {}, rows = [];
    for (var d = from.slice(0, 7) + "-01"; d <= to; d = addDays(d, 31).slice(0, 7) + "-01") {
      var row = { start: d, secs: 0, km: 0, count: 0 };
      months[d.slice(0, 7)] = row;
      rows.push(row);
    }
    list.forEach(function (a) {
      if (a.date < from || a.date > to) return;
      var month = months[a.date.slice(0, 7)];
      month.secs += a.elapsed; month.km += a.distance / 1000; month.count++;
    });
    return rows;
  }

  function hybridCategory(sport) {
    var group = sportLabel(sport);
    if (group === "Running") return "running";
    if (group === CONDITIONING) return "conditioning";
    return group === "Strength" ? "strength" : "";
  }

  function hybridVolume(list, from, to, daily) {
    var first = rangeOf("week", from).from, buckets = [], step = daily ? 1 : 7;
    for (var d = first; d <= to; d = addDays(d, step)) {
      buckets.push({ start: d, running: 0, strength: 0, conditioning: 0 });
    }
    var start = Date.parse(first);
    list.forEach(function (a) {
      if (a.date < from || a.date > to) return;
      var bucket = buckets[Math.floor((Date.parse(a.date) - start) / (step * 864e5))];
      var category = hybridCategory(a.sport);
      if (category) bucket[category] += a.elapsed;
    });
    return buckets;
  }

  // Totals per Monday-based week, oldest first, for the `weeks` weeks up to and including `today`.
  function weeklyVolume(list, weeks, today) {
    var end = new Date(today + "T00:00:00Z"), monday = new Date(end.getTime() - ((end.getUTCDay() + 6) % 7) * 86400000);
    var out = [];
    for (var i = weeks - 1; i >= 0; i--) out.push({ start: isoDate(new Date(monday.getTime() - i * 7 * 86400000)), secs: 0, km: 0, count: 0 });
    list.forEach(function (a) {
      for (var w = out.length - 1; w >= 0; w--) {
        if (a.date >= out[w].start) {
          if (a.date <= today) { out[w].secs += a.elapsed; out[w].km += a.distance / 1000; out[w].count++; }
          return;
        }
      }
    });
    return out;
  }

  function trainingSummary(list) {
    var s = { count: list.length, secs: 0, km: 0, elevation: 0, longestRun: null };
    list.forEach(function (a) {
      s.secs += a.elapsed;
      s.km += a.distance / 1000;
      s.elevation += a.elevation;
      if (a.runType && (!s.longestRun || a.distance > s.longestRun.distance)) s.longestRun = a;
    });
    return s;
  }

  function runTypeSplit(list) {
    return Object.keys(RUN_TYPES).map(function (type) {
      var runs = list.filter(function (a) { return a.runType === type; }), s = trainingSummary(runs);
      return { type: type, label: RUN_TYPES[type], count: s.count, secs: s.secs, km: s.km };
    }).filter(function (g) { return g.count; });
  }

  function editionsOf(races, race) {
    return races.filter(function (r) { return r.series === race.series; }).sort(function (a, b) { return a.date < b.date ? -1 : 1; });
  }

  // Google encoded polyline (precision 5) -> [[lat, lng], ...]
  function decodePolyline(encoded) {
    var points = [], i = 0, lat = 0, lng = 0;
    function next() {
      var shift = 0, result = 0, b;
      do { b = encoded.charCodeAt(i++) - 63; result |= (b & 31) << shift; shift += 5; } while (b >= 32);
      return result & 1 ? ~(result >> 1) : result >> 1;
    }
    while (i < (encoded || "").length) {
      lat += next(); lng += next();
      points.push([lat / 1e5, lng / 1e5]);
    }
    return points;
  }

  // Compact pager: first two, the current page and its neighbours, last two; null marks a gap.
  function pageWindow(current, pages) {
    var keep = [1, 2, current - 1, current, current + 1, pages - 1, pages], out = [];
    for (var n = 1; n <= pages; n++) {
      if (keep.indexOf(n) >= 0) out.push(n);
      else if (out[out.length - 1] !== null) out.push(null);
    }
    return out;
  }

  return {
    pageWindow: pageWindow, garminUrl: garminUrl,
    HALF_KM: HALF_KM, MARATHON_KM: MARATHON_KM,
    num: num, fmt: fmt, km: km, seconds: seconds, clock: clock, hoursMinutes: hoursMinutes, pace: pace, rank: rank, topPercent: topPercent,
    seriesName: seriesName, decodePolyline: decodePolyline,
    prepareRaces: prepareRaces, years: years, inYear: inYear, summarize: summarize,
    monthlyVolume: monthlyVolume, yearlyVolume: yearlyVolume, mix: mix,
    personalRecords: personalRecords, bestPerformances: bestPerformances, sportSplit: sportSplit, sportGroups: sportGroups, OTHER: OTHER, isoWeek: isoWeek, editionsOf: editionsOf,
    RUN_TYPES: RUN_TYPES, sportLabel: sportLabel, runType: runType, prepareTraining: prepareTraining, runHighlights: runHighlights,
    weeklyVolume: weeklyVolume, hybridVolume: hybridVolume, hybridCategory: hybridCategory,
    trainingSummary: trainingSummary, runTypeSplit: runTypeSplit,
    trainingAnchor: trainingAnchor, monthlyTraining: monthlyTraining,
    addDays: addDays, weekday: weekday, rangeOf: rangeOf, shiftAnchor: shiftAnchor, dailyVolume: dailyVolume
  };
});
