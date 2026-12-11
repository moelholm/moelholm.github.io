// Pure data logic for the dashboard and race intelligence pages (no DOM access).
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory(require("./race-types.js"));
  else root.PlatformCore = factory(root.RaceTypes);
})(this, function (RaceTypes) {
  "use strict";

  var HALF_KM = 21.0975;
  var MARATHON_KM = 42.195;
  var SPORT_LABELS = { Run: "Running", TrailRun: "Running", HybridRacing: "HYROX training", HighIntensityIntervalTraining: "HYROX training", Swim: "Swimming", Hike: "Hiking", WeightTraining: "Strength", Workout: "Strength" };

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

  // "Kullamannen by UTMB - 2025" and "Kullamannen by UTMB 2026" belong to the same series.
  function seriesKey(title) {
    return title.toLowerCase().replace(/\b20\d\d\b/g, "").replace(/[^a-z0-9æøåäö]+/g, " ").trim();
  }

  function seriesName(title) {
    return title.replace(/\s*[-|]?\s*\b20\d\d\b\s*/g, " ").replace(/\s[-|]\s*$/, "").trim();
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
    r.terrain = r.types.indexOf("trail") > -1 ? "trail" : "road";
    r.paceKm = r.types.indexOf("marathon") > -1 ? MARATHON_KM : r.types.indexOf("halfmarathon") > -1 ? HALF_KM : r.distance;
    r.series = seriesKey(r.title);
    r.name = seriesName(r.title);
    r.cover = r.photos.length ? r.photos[0] : "";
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
      var label = SPORT_LABELS[a.sport] || a.sport;
      var g = by[label] = by[label] || { label: label, secs: 0, km: 0, count: 0 };
      g.secs += a.moving;
      g.km += a.distance / 1000;
      g.count++;
    });
    return Object.keys(by).map(function (k) { return by[k]; }).sort(function (a, b) { return b.secs - a.secs; });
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

  return {
    HALF_KM: HALF_KM, MARATHON_KM: MARATHON_KM,
    num: num, fmt: fmt, km: km, seconds: seconds, clock: clock, pace: pace, rank: rank, topPercent: topPercent,
    seriesKey: seriesKey, seriesName: seriesName, decodePolyline: decodePolyline,
    prepareRaces: prepareRaces, years: years, inYear: inYear, summarize: summarize,
    monthlyVolume: monthlyVolume, yearlyVolume: yearlyVolume, mix: mix,
    personalRecords: personalRecords, bestPerformances: bestPerformances, sportSplit: sportSplit, editionsOf: editionsOf
  };
});
