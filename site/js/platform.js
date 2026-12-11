(function () {
  "use strict";

  var dataEl = document.getElementById("platform-data");
  if (!dataEl) return;
  var DATA = JSON.parse(dataEl.textContent);

  // ---------- helpers ----------
  function $(sel, root) { return (root || document).querySelector(sel); }
  function esc(s) {
    return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
    });
  }
  function num(v) { var n = Number(v); return isFinite(n) ? n : 0; }
  function fmt(n, d) {
    return Number(n).toLocaleString("en-US", { minimumFractionDigits: d || 0, maximumFractionDigits: d || 0 });
  }
  function seconds(dur) {
    var m = /^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s)?$/i.exec(String(dur || "").trim());
    if (!m) return 0;
    return num(m[1]) * 3600 + num(m[2]) * 60 + num(m[3]);
  }
  function clock(sec) {
    var h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = Math.round(sec % 60);
    if (s === 60) { s = 0; m += 1; }
    var p = function (x) { return (x < 10 ? "0" : "") + x; };
    return h + ":" + p(m) + ":" + p(s);
  }
  function pace(sec, km) {
    if (!sec || !km) return "-";
    var p = sec / km, m = Math.floor(p / 60), s = Math.round(p % 60);
    if (s === 60) { m += 1; s = 0; }
    return m + ":" + (s < 10 ? "0" : "") + s + " /km";
  }
  function rank(position) {
    var m = /(\d+)(?:st|nd|rd|th)?\s+of\s+(\d+)/i.exec(position || "");
    return m ? { place: num(m[1]), total: num(m[2]) } : null;
  }
  function seriesKey(title) {
    return title.toLowerCase().replace(/\b20\d\d\b/g, "").replace(/[^a-z0-9æøåäö]+/g, " ").trim();
  }
  function seriesName(title) {
    return title.replace(/\s*[-|]?\s*\b20\d\d\b\s*/g, " ").replace(/\s[-|]\s*$/, "").trim();
  }
  function monthLabel(i) { return ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][i]; }
  function longDate(iso) {
    return new Date(iso + "T12:00:00").toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", year: "numeric" });
  }

  function distanceClass(r) {
    var km = r.distance, hours = r.secs / 3600;
    if (r.tags.indexOf("backyard-ultra") > -1 || (hours >= 6 && r.secs % 3600 === 0)) return "Timed";
    if (km >= 160) return "100 miles";
    if (km >= 100) return "100K";
    if (km >= 50) return "50K+";
    if (km >= 41) return "Marathon";
    if (km >= 20) return km <= 22 ? "Half marathon" : "Other";
    return km >= 9 ? "10K" : "Short";
  }
  function terrainOf(r) {
    var t = (r.type || "").replace(/\(no trails\)/i, "").toLowerCase();
    if (/trail/.test(t)) return "Trail";
    if (/road/.test(t)) return "Road";
    if (/gravel/.test(t)) return "Gravel";
    return r.tags.indexOf("trailrunning") > -1 ? "Trail" : "Road";
  }
  function shortClass(r) {
    return { "Half marathon": "Half", "100 miles": "100 miles" }[r.cls] || r.cls;
  }

  var races = DATA.races.map(function (r) {
    r.distance = num(r.distance);
    r.elevation = r.elevation === "" ? null : num(r.elevation);
    r.secs = seconds(r.duration);
    r.year = r.date.slice(0, 4);
    r.rank = rank(r.position);
    r.relay = r.tags.indexOf("relay") > -1;
    r.cls = distanceClass(r);
    r.paceKm = r.cls === "Half marathon" ? 21.0975 : r.cls === "Marathon" ? 42.195 : r.distance;
    r.terrain = terrainOf(r);
    r.series = seriesKey(r.title);
    r.name = seriesName(r.title);
    r.cover = r.photos.length ? r.photos[0] : "";
    return r;
  }).sort(function (a, b) { return a.date < b.date ? 1 : -1; });

  var PALETTE = ["#10b981", "#22b8cf", "#8b5cf6", "#f59e0b", "#f43f5e", "#64748b"];

  // ---------- SVG charts ----------
  function donut(parts, centerTop, centerBottom) {
    var total = parts.reduce(function (s, p) { return s + p.value; }, 0);
    if (!total) return '<p class="pf-empty">No data for this selection.</p>';
    var R = 54, C = 2 * Math.PI * R, offset = 0, arcs = "";
    parts.forEach(function (p, i) {
      var len = (p.value / total) * C;
      arcs += '<circle r="' + R + '" cx="70" cy="70" fill="none" stroke="' + PALETTE[i % PALETTE.length] +
        '" stroke-width="16" stroke-dasharray="' + Math.max(len - 2, 0) + " " + (C - Math.max(len - 2, 0)) +
        '" stroke-dashoffset="' + (-offset) + '" transform="rotate(-90 70 70)"/>';
      offset += len;
    });
    var legend = parts.map(function (p, i) {
      return '<li><i style="background:' + PALETTE[i % PALETTE.length] + '"></i><span><strong>' + esc(p.label) + " - " +
        Math.round((p.value / total) * 100) + '%</strong><small>' + esc(p.sub) + "</small></span></li>";
    }).join("");
    return '<svg viewBox="0 0 140 140" class="pf-donut__svg" role="img" aria-label="' + esc(centerTop + " " + centerBottom) + '">' + arcs +
      '<text x="70" y="68" text-anchor="middle" class="pf-donut__num">' + esc(centerTop) + '</text>' +
      '<text x="70" y="86" text-anchor="middle" class="pf-donut__cap">' + esc(centerBottom) + "</text></svg>" +
      '<ul class="pf-legend">' + legend + "</ul>";
  }

  function smooth(pts) {
    if (pts.length < 2) return "";
    var d = "M" + pts[0][0] + "," + pts[0][1];
    for (var i = 1; i < pts.length; i++) {
      var mx = (pts[i - 1][0] + pts[i][0]) / 2;
      d += " C" + mx + "," + pts[i - 1][1] + " " + mx + "," + pts[i][1] + " " + pts[i][0] + "," + pts[i][1];
    }
    return d;
  }

  function barChart(host, points, unit) {
    var W = 720, H = 260, L = 44, B = 28, T = 14, R = 10;
    var max = Math.max.apply(null, points.map(function (p) { return p.value; }).concat([1]));
    var step = max <= 100 ? 25 : max <= 250 ? 50 : max <= 600 ? 100 : 250;
    var top = Math.ceil(max / step) * step;
    var iw = W - L - R, ih = H - T - B, bw = iw / points.length;
    var svg = '<svg viewBox="0 0 ' + W + " " + H + '" preserveAspectRatio="none" role="img" aria-label="Race volume chart">' +
      '<defs><linearGradient id="pfbar" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#10b981" stop-opacity=".95"/><stop offset="1" stop-color="#10b981" stop-opacity=".28"/></linearGradient></defs>';
    for (var g = 0; g <= top; g += step) {
      var y = T + ih - (g / top) * ih;
      svg += '<line x1="' + L + '" x2="' + (W - R) + '" y1="' + y + '" y2="' + y + '" class="pf-grid-line"/>' +
        '<text x="' + (L - 8) + '" y="' + (y + 4) + '" text-anchor="end" class="pf-axis">' + g + (g === 0 ? " " + unit : "") + "</text>";
    }
    var line = [];
    points.forEach(function (p, i) {
      var h = (p.value / top) * ih, x = L + i * bw + bw * 0.18, w = bw * 0.64, y2 = T + ih - h;
      svg += '<rect class="pf-bar" x="' + x + '" y="' + y2 + '" width="' + w + '" height="' + Math.max(h, p.value ? 2 : 0) +
        '" rx="4" fill="url(#pfbar)" data-i="' + i + '"/>' +
        '<text x="' + (x + w / 2) + '" y="' + (H - 8) + '" text-anchor="middle" class="pf-axis">' + esc(p.label) + "</text>";
      line.push([x + w / 2, Math.min(y2, T + ih - 1)]);
    });
    svg += '<path d="' + smooth(line) + '" class="pf-line"/></svg>';
    host.innerHTML = svg + '<div class="pf-tip" hidden></div>';
    var tip = $(".pf-tip", host);
    host.querySelectorAll(".pf-bar").forEach(function (bar) {
      function show() {
        var p = points[bar.getAttribute("data-i")], rect = bar.getBoundingClientRect(), hr = host.getBoundingClientRect();
        tip.innerHTML = "<strong>" + esc(p.label) + " - " + fmt(p.value, 0) + " " + unit + "</strong>" + (p.detail ? "<br><span>" + esc(p.detail) + "</span>" : "");
        tip.hidden = false;
        tip.style.left = Math.min(Math.max(rect.left - hr.left + rect.width / 2, 70), hr.width - 70) + "px";
        tip.style.top = Math.max(rect.top - hr.top - 8, 0) + "px";
      }
      bar.addEventListener("mouseenter", show);
      bar.addEventListener("focus", show);
      bar.addEventListener("mouseleave", function () { tip.hidden = true; });
    });
  }

  // ---------- Endurance Dashboard ----------
  function initDashboard(root) {
    var years = Array.from(new Set(races.map(function (r) { return r.year; }))).sort().reverse();
    var state = { year: years[0] || "all", mode: "months" };

    function sel() { return state.year === "all" ? races : races.filter(function (r) { return r.year === state.year; }); }
    function stats(list) {
      var km = 0, secs = 0, longest = null, ultra = 0, mara = 0, half = 0;
      list.forEach(function (r) {
        km += r.distance; secs += r.secs;
        if (!longest || r.distance > longest.distance) longest = r;
        if (r.distance >= 50 || r.cls === "Timed") ultra++;
        else if (r.cls === "Marathon") mara++;
        else if (r.cls === "Half marathon") half++;
      });
      return { km: km, secs: secs, longest: longest, ultra: ultra, mara: mara, half: half, count: list.length };
    }
    function delta(cur, prev, label) {
      if (!prev) return '<span class="pf-delta pf-delta--flat">&nbsp;</span>';
      var d = Math.round(((cur - prev) / prev) * 100);
      return '<span class="pf-delta ' + (d >= 0 ? "pf-delta--up" : "pf-delta--down") + '">' + (d >= 0 ? "+" : "") + d + "% vs " + label + "</span>";
    }

    function renderPills() {
      var items = years.concat(["all"]);
      $("[data-year-pills]", root).innerHTML = items.map(function (y) {
        return '<button type="button" class="pf-pill' + (y === state.year ? " is-active" : "") + '" data-year="' + y + '">' + (y === "all" ? "All years" : y) + "</button>";
      }).join("");
    }

    function renderKpis(list) {
      var s = stats(list), prevYear = state.year === "all" ? null : String(num(state.year) - 1);
      var p = prevYear ? stats(races.filter(function (r) { return r.year === prevYear; })) : null;
      if (p && !p.count) p = null;
      var cards = [
        { icon: "fa-route", label: "Total race distance", value: fmt(s.km) + " km", sub: p ? delta(s.km, p.km, prevYear) : "Across all races" },
        { icon: "fa-stopwatch", label: "Hours racing", value: fmt(s.secs / 3600, 1) + " h", sub: p ? delta(s.secs, p.secs, prevYear) : "Combined finish time" },
        { icon: "fa-mountain", label: "Longest race", value: s.longest ? fmt(s.longest.distance, s.longest.distance % 1 ? 1 : 0) + " km" : "-", sub: s.longest ? esc(s.longest.name) : "" },
        { icon: "fa-medal", label: "Races", value: s.count + (s.count === 1 ? " race" : " races"), sub: s.ultra + " ultra · " + s.mara + " marathon · " + s.half + " half" }
      ];
      $("[data-kpis]", root).innerHTML = cards.map(function (c) {
        return '<article class="pf-kpi"><p class="pf-kpi__label"><i class="fa-solid ' + c.icon + '"></i> ' + c.label +
          '</p><p class="pf-kpi__value">' + c.value + '</p><p class="pf-kpi__sub">' + c.sub + "</p></article>";
      }).join("");
    }

    function renderChart(list) {
      var points = [], note = "";
      if (state.mode === "years") {
        years.slice().reverse().forEach(function (y) {
          var s = stats(races.filter(function (r) { return r.year === y; }));
          points.push({ label: y, value: s.km, detail: s.count + " races" });
        });
        note = "Total race distance per year.";
      } else {
        var months = {};
        sel().forEach(function (r) {
          var k = state.year === "all" ? r.date.slice(0, 7) : r.date.slice(5, 7);
          (months[k] = months[k] || []).push(r);
        });
        var keys = [];
        if (state.year === "all") {
          keys = Object.keys(months).sort();
        } else {
          for (var i = 1; i <= 12; i++) keys.push((i < 10 ? "0" : "") + i);
        }
        keys.forEach(function (k) {
          var list2 = months[k] || [], idx = num(k.slice(-2)) - 1;
          var km = list2.reduce(function (a, r) { return a + r.distance; }, 0);
          points.push({
            label: monthLabel(idx) + (state.year === "all" ? " " + k.slice(2, 4) : ""),
            value: km,
            detail: list2.map(function (r) { return r.name; }).join(", ")
          });
        });
        note = "Distance covered in races per month" + (state.year === "all" ? "." : " in " + state.year + ".");
      }
      barChart($("[data-volume-chart]", root), points, "km");
      var active = points.filter(function (p) { return p.value; });
      var avg = active.length ? active.reduce(function (a, p) { return a + p.value; }, 0) / active.length : 0;
      $("[data-chart-note]", root).textContent = note + (avg ? " Average " + fmt(avg) + " km per active " + (state.mode === "years" ? "year" : "month") + "." : "");
    }

    function renderMix(list) {
      var groups = {};
      list.forEach(function (r) {
        var g = groups[shortClass(r)] = groups[shortClass(r)] || { value: 0, km: 0 };
        g.value++; g.km += r.distance;
      });
      var parts = Object.keys(groups).sort(function (a, b) { return groups[b].value - groups[a].value; }).map(function (k) {
        return { label: k, value: groups[k].value, sub: groups[k].value + (groups[k].value === 1 ? " race · " : " races · ") + fmt(groups[k].km) + " km" };
      });
      $("[data-mix-label]", root).textContent = state.year === "all" ? "All years" : state.year;
      $("[data-mix]", root).innerHTML = donut(parts, String(list.length), "races");
    }

    function renderPrs() {
      function best(filter, byDistance) {
        var c = races.filter(function (r) { return !r.relay && r.secs && filter(r); });
        c.sort(function (a, b) { return byDistance ? b.distance - a.distance : a.secs - b.secs; });
        return c[0];
      }
      var rows = [
        ["Half marathon", best(function (r) { return r.cls === "Half marathon"; }), "time"],
        ["Marathon", best(function (r) { return r.cls === "Marathon"; }), "time"],
        ["100K", best(function (r) { return r.cls === "100K"; }), "time"],
        ["100 miles", best(function (r) { return r.cls === "100 miles"; }), "time"],
        ["Longest distance", best(function () { return true; }, true), "dist"]
      ].filter(function (r) { return r[1]; });
      $("[data-prs]", root).innerHTML = rows.map(function (row) {
        var r = row[1];
        var timeStr = row[2] === "time" ? clock(r.secs) : fmt(r.distance, r.distance % 1 ? 1 : 0) + " km";
        return '<div class="pf-pr"><span class="pf-pr__label">' + row[0] + '</span><code class="pf-pr__value">' + esc(timeStr) +
          '</code><a class="pf-pr__where" href="' + esc(r.url) + '">' + esc(r.name) + " " + r.year + '<small>' +
          (row[2] === "time" ? pace(r.secs, r.paceKm) : clock(r.secs)) + "</small></a></div>";
      }).join("") || '<p class="pf-empty">No records yet.</p>';
    }

    function renderBest(list) {
      $("[data-best-label]", root).textContent = state.year === "all" ? "All years" : state.year;
      var ranked = list.filter(function (r) { return r.rank && !r.relay; }).sort(function (a, b) {
        return a.rank.place / a.rank.total - b.rank.place / b.rank.total;
      }).slice(0, 5);
      $("[data-best]", root).innerHTML = ranked.map(function (r) {
        var top = Math.max(1, Math.round((r.rank.place / r.rank.total) * 100));
        return '<li><a href="' + esc(r.url) + '"><strong>' + esc(r.name) + " " + r.year + " - " + fmt(r.distance, r.distance % 1 ? 1 : 0) + ' km</strong>' +
          "<span>#" + r.rank.place + " of " + fmt(r.rank.total) + " · top " + top + "% · " + esc(r.location) + "</span></a>" +
          '<em class="pf-medal">' + (r.rank.place <= 3 ? ["🥇", "🥈", "🥉"][r.rank.place - 1] : "") + "</em></li>";
      }).join("") || '<li class="pf-empty">No ranked results.</li>';
    }

    function renderSports() {
      var by = {};
      DATA.activities.forEach(function (a) {
        var label = { Run: "Running", Ride: "Cycling", HybridRacing: "HYROX", WeightTraining: "Strength", Workout: "Strength" }[a.sport] || a.sport;
        var g = by[label] = by[label] || { value: 0, km: 0 };
        g.value += a.moving; g.km += a.distance / 1000;
      });
      var parts = Object.keys(by).sort(function (a, b) { return by[b].value - by[a].value; }).map(function (k) {
        return { label: k, value: by[k].value, sub: fmt(by[k].value / 3600, 1) + " h · " + fmt(by[k].km, 1) + " km" };
      });
      var count = DATA.activities.length;
      $("[data-sports]", root).innerHTML = donut(parts, String(count), "activities");
    }

    function render() {
      var list = sel();
      renderPills(); renderKpis(list); renderChart(list); renderMix(list); renderPrs(); renderBest(list);
    }

    root.addEventListener("click", function (e) {
      var pill = e.target.closest("[data-year]");
      if (pill) { state.year = pill.getAttribute("data-year"); render(); return; }
      var mode = e.target.closest("[data-chart-mode]");
      if (mode) {
        state.mode = mode.getAttribute("data-chart-mode");
        root.querySelectorAll("[data-chart-mode]").forEach(function (b) { b.classList.toggle("is-active", b === mode); });
        renderChart(sel());
      }
    });
    renderSports();
    render();
  }

  // ---------- Race Intelligence ----------
  function initIntel(root) {
    var filters = { search: "", distance: "", terrain: "", country: "", year: "" };
    var selected = null, compareWith = null, comparing = false, map = null, mapLayer = null;
    var order = ["Short", "10K", "Half marathon", "Marathon", "Other", "50K+", "100K", "100 miles", "Timed"];

    function fillSelect(key, values) {
      var el = $('[data-f="' + key + '"]', root);
      values.forEach(function (v) { var o = document.createElement("option"); o.value = v; o.textContent = v; el.appendChild(o); });
    }
    function uniq(fn) { return Array.from(new Set(races.map(fn))).filter(Boolean); }
    fillSelect("distance", uniq(function (r) { return r.cls; }).sort(function (a, b) { return order.indexOf(a) - order.indexOf(b); }));
    fillSelect("terrain", uniq(function (r) { return r.terrain; }).sort());
    fillSelect("country", uniq(function (r) { return r.country; }).sort());
    fillSelect("year", uniq(function (r) { return r.year; }).sort().reverse());

    function filtered() {
      var q = filters.search.toLowerCase();
      return races.filter(function (r) {
        return (!q || (r.title + " " + r.location).toLowerCase().indexOf(q) > -1) &&
          (!filters.distance || r.cls === filters.distance) &&
          (!filters.terrain || r.terrain === filters.terrain) &&
          (!filters.country || r.country === filters.country) &&
          (!filters.year || r.year === filters.year);
      });
    }
    function badge(r) {
      var c = r.cls === "Marathon" ? "marathon" : r.cls === "Half marathon" ? "half" : r.cls === "Timed" ? "timed" : r.distance >= 50 ? "ultra" : r.terrain === "Trail" ? "trail" : "road";
      return '<span class="pf-tag pf-tag--' + c + '">' + esc(r.cls === "Half marathon" ? "Half" : r.cls === "Timed" ? "Timed" : r.distance >= 50 ? "Ultra" : r.terrain) + "</span>";
    }
    function distStr(r) { return fmt(r.distance, r.distance % 1 ? 1 : 0) + " km"; }
    function placeStr(r) { return r.rank ? "#" + r.rank.place + " / " + fmt(r.rank.total) : "-"; }
    function thumb(r) {
      return r.cover ? '<img src="' + esc(r.cover) + '" alt="" loading="lazy">' : '<span class="pf-thumb__ph"><i class="fa-solid fa-person-running"></i></span>';
    }

    function renderList() {
      var list = filtered(), km = list.reduce(function (a, r) { return a + r.distance; }, 0);
      $("[data-summary]", root).textContent = list.length + " races · " + fmt(km) + " km";
      $("[data-list]", root).innerHTML = list.map(function (r) {
        return '<li><button type="button" class="pf-item' + (selected === r ? " is-active" : "") + (comparing && compareWith === r ? " is-compare" : "") +
          '" data-url="' + esc(r.url) + '"><span class="pf-thumb">' + thumb(r) + '</span><span class="pf-item__body"><strong>' + esc(r.title) +
          "</strong><small>" + distStr(r) + " · " + esc(r.duration || "-") + (r.rank ? " · #" + r.rank.place : "") + "</small></span>" + badge(r) + "</button></li>";
      }).join("") || '<li class="pf-empty">No races match these filters.</li>';
    }

    function stat(label, value, sub) {
      return '<div class="pf-stat"><span>' + label + "</span><strong>" + value + "</strong>" + (sub ? "<small>" + sub + "</small>" : "") + "</div>";
    }
    function editionsOf(r) {
      return races.filter(function (x) { return x.series === r.series; }).sort(function (a, b) { return a.date < b.date ? -1 : 1; });
    }
    function links(r) {
      var out = '<a class="pf-btn" href="' + esc(r.url) + '"><i class="fa-regular fa-file-lines"></i> Race report</a>';
      if (r.results) out += '<a class="pf-btn" href="' + esc(r.results) + '" target="_blank" rel="noopener"><i class="fa-solid fa-list-ol"></i> Official results</a>';
      if (r.strava) out += '<a class="pf-btn" href="' + esc(r.strava) + '" target="_blank" rel="noopener"><i class="fa-brands fa-strava"></i> Strava</a>';
      if (r.website) out += '<a class="pf-btn" href="' + esc(r.website) + '" target="_blank" rel="noopener"><i class="fa-solid fa-globe"></i> Website</a>';
      return out;
    }

    function renderDetail() {
      var host = $("[data-detail]", root), r = selected;
      if (!r) { host.innerHTML = '<p class="pf-empty">Select a race to see the details.</p>'; return; }
      var eds = editionsOf(r), p = pace(r.secs, r.paceKm);
      var html = '<article class="pf-hero-card"' + (r.cover ? ' style="background-image:linear-gradient(90deg,rgba(10,16,23,.95) 20%,rgba(10,16,23,.35)),url(\'' + esc(r.cover) + '\')"' : "") + '>' +
        "<h2>" + esc(r.title) + '</h2><p class="pf-meta"><i class="fa-regular fa-calendar"></i> ' + longDate(r.date) +
        (r.location ? ' &nbsp;·&nbsp; <i class="fa-solid fa-location-dot"></i> ' + esc(r.location) + (r.country ? ", " + esc(r.country) : "") : "") +
        '</p><div class="pf-tags">' + badge(r) + '<span class="pf-tag">' + distStr(r) + "</span>" +
        (r.elevation ? '<span class="pf-tag">' + fmt(r.elevation) + " m+</span>" : "") + '<span class="pf-tag">' + esc(r.terrain) + "</span></div></article>" +
        '<div class="pf-stats">' + stat("Time", esc(r.duration ? clock(r.secs) : "-")) + stat("Position", esc(placeStr(r)), r.rank ? "top " + Math.max(1, Math.round(r.rank.place / r.rank.total * 100)) + "%" : "") +
        stat("Avg pace", esc(p)) + stat("Elevation", r.elevation ? fmt(r.elevation) + " m+" : "-", r.elevation ? fmt(r.elevation / r.distance, 1) + " m/km" : "") + "</div>" +
        '<div class="pf-detail-grid"><div class="pf-panel"><h3>Location</h3><div class="pf-map" data-map></div></div>' +
        '<div class="pf-panel"><h3>' + (eds.length > 1 ? "Editions" : "Race info") + "</h3><div data-editions></div></div></div>";
      if (r.photos.length) {
        html += '<div class="pf-panel"><h3>Photos</h3><div class="pf-photos">' + r.photos.map(function (src) {
          return '<img class="spotlight" src="' + esc(src) + '" data-src="' + esc(src) + '" alt="Photo from ' + esc(r.title) + '" loading="lazy">';
        }).join("") + "</div></div>";
      }
      html += '<div class="pf-actions">' + links(r) +
        '<button type="button" class="pf-btn pf-btn--primary" data-compare-toggle><i class="fa-solid fa-scale-balanced"></i> ' + (comparing ? "Close comparison" : "Compare") + "</button></div>";
      if (comparing) html += compareHtml(r);
      host.innerHTML = html;
      renderEditions(r, eds);
      renderMap(r);
    }

    function renderEditions(r, eds) {
      var el = $("[data-editions]", root);
      if (eds.length < 2) {
        el.innerHTML = '<p class="pf-note">' + esc(r.type || "No other editions recorded yet.") + "</p>";
        return;
      }
      var maxPace = Math.max.apply(null, eds.map(function (e) { return e.secs / (e.paceKm || 1); }));
      el.innerHTML = '<ul class="pf-eds">' + eds.map(function (e) {
        var w = Math.round((e.secs / (e.paceKm || 1)) / maxPace * 100);
        return '<li class="' + (e === r ? "is-current" : "") + '"><button type="button" data-url="' + esc(e.url) + '"><b>' + e.year + "</b><span class=\"pf-eds__bar\"><i style=\"width:" + w + '%"></i></span><small>' +
          distStr(e) + " · " + esc(e.duration) + (e.rank ? " · " + placeStr(e) : "") + "</small></button></li>";
      }).join("") + '</ul><p class="pf-note">Bars show average pace - shorter is faster.</p>' +
        '<button type="button" class="pf-btn" data-compare-edition><i class="fa-solid fa-scale-balanced"></i> Compare ' + eds.map(function (e) { return e.year; }).join(" / ") + "</button>";
    }

    function renderMap(r) {
      var el = $("[data-map]", root);
      if (!el) return;
      if (!window.L || r.lat === "" || r.lng === "") { el.innerHTML = '<p class="pf-empty">' + (window.L ? "No location data." : "Map unavailable.") + "</p>"; return; }
      if (map) { map.remove(); map = null; }
      map = L.map(el, { scrollWheelZoom: false }).setView([num(r.lat), num(r.lng)], 9);
      L.tileLayer("https://{s}.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}{r}.png", {
        attribution: "&copy; OpenStreetMap contributors &copy; CARTO", maxZoom: 18
      }).addTo(map);
      L.circleMarker([num(r.lat), num(r.lng)], { radius: 9, color: "#10b981", weight: 3, fillColor: "#10b981", fillOpacity: 0.35 }).addTo(map);
    }

    function compareHtml(a) {
      var others = races.filter(function (x) { return x !== a; });
      if (!compareWith || compareWith === a) compareWith = editionsOf(a).filter(function (x) { return x !== a; })[0] || others[0];
      var b = compareWith;
      var options = others.map(function (x) {
        return '<option value="' + esc(x.url) + '"' + (x === b ? " selected" : "") + ">" + esc(x.title) + "</option>";
      }).join("");
      function row(label, va, vb, better) {
        var cls = better === 0 ? "" : better < 0 ? "pf-win-a" : "pf-win-b";
        return '<tr class="' + cls + '"><th>' + label + "</th><td>" + va + "</td><td>" + vb + "</td></tr>";
      }
      function cmp(x, y, lowerBetter) { return x === y || !x || !y ? 0 : ((x < y) === lowerBetter ? -1 : 1); }
      var pa = a.secs / (a.paceKm || 1), pb = b.secs / (b.paceKm || 1);
      var ta = a.rank ? a.rank.place / a.rank.total : 0, tb = b.rank ? b.rank.place / b.rank.total : 0;
      return '<div class="pf-panel pf-compare"><h3>Compare races</h3><label class="pf-field">Compare with <select data-compare-select>' + options + "</select></label>" +
        '<table><thead><tr><th></th><th>' + esc(a.title) + "</th><th>" + esc(b.title) + "</th></tr></thead><tbody>" +
        row("Date", a.date, b.date, 0) + row("Distance", distStr(a), distStr(b), cmp(a.distance, b.distance, false)) +
        row("Time", esc(a.duration), esc(b.duration), cmp(a.secs, b.secs, true)) + row("Avg pace", pace(a.secs, a.paceKm), pace(b.secs, b.paceKm), a.cls === b.cls ? cmp(pa, pb, true) : 0) +
        row("Position", placeStr(a), placeStr(b), cmp(ta, tb, true)) +
        row("Elevation", a.elevation ? fmt(a.elevation) + " m+" : "-", b.elevation ? fmt(b.elevation) + " m+" : "-", 0) + "</tbody></table></div>";
    }

    function byUrl(u) { return races.filter(function (r) { return r.url === u; })[0]; }
    function select(r, push) {
      selected = r; comparing = comparing && !!r; renderList(); renderDetail();
      if (push && r) history.replaceState(null, "", "#" + encodeURIComponent(r.url.split("/").pop()));
    }

    root.addEventListener("input", function (e) {
      var key = e.target.getAttribute && e.target.getAttribute("data-f");
      if (!key) return;
      filters[key] = e.target.value; renderList();
    });
    root.addEventListener("change", function (e) {
      if (e.target.hasAttribute("data-compare-select")) { compareWith = byUrl(e.target.value); renderDetail(); }
    });
    root.addEventListener("click", function (e) {
      var item = e.target.closest("[data-url]");
      if (item) {
        var r = byUrl(item.getAttribute("data-url"));
        if (comparing && selected && r !== selected && item.classList.contains("pf-item")) { compareWith = r; renderList(); renderDetail(); return; }
        select(r, true); return;
      }
      if (e.target.closest("[data-compare-toggle]")) { comparing = !comparing; renderDetail(); renderList(); return; }
      if (e.target.closest("[data-compare-edition]")) {
        var eds = editionsOf(selected), i = eds.indexOf(selected);
        compareWith = eds[i + 1] || eds[i - 1]; comparing = true; renderDetail(); renderList();
      }
    });

    var hash = decodeURIComponent(location.hash.slice(1));
    var initial = hash ? races.filter(function (r) { return r.url.split("/").pop() === hash; })[0] : null;
    renderList();
    select(initial || filtered()[0] || null, false);
    window.addEventListener("load", function () { if (selected) renderMap(selected); });
  }

  var dash = $("[data-endurance]");
  if (dash) initDashboard(dash);
  var intel = $("[data-race-intel]");
  if (intel) initIntel(intel);
})();
