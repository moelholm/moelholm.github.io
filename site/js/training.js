// Only fetch the archive for a historical range or a deep-linked older session.
(function () {
  "use strict";

  var root = document.querySelector("[data-training]");
  var dataEl = document.getElementById("platform-data");
  if (!root || !dataEl) return;

  var C = PlatformCore, esc = PlatformCharts.esc, stat = PlatformCharts.stat, fmt = C.fmt;
  var DATA = JSON.parse(dataEl.textContent);
  var all = C.prepareTraining(DATA.activities, DATA.races);
  var VIEWS = [["week", "Week"], ["month", "Month"], ["all", "6 months"], ["year", "Year"]];
  var PAGE_SIZE = 12;
  var today = new Date().toISOString().slice(0, 10);
  var window6 = C.rangeOf("all", today);
  var state = {}, archiveMonths = DATA.archiveMonths || [], loaded = new Set(), pending = new Map(), idIndex, revision = 0;
  var start = archiveMonths.length ? archiveMonths.slice().sort()[0] + "-01" : window6.from;
  var formatters = {};

  function $(selector) { return root.querySelector(selector); }
  function day(iso, opts) {
    var key = JSON.stringify(opts);
    var f = formatters[key] || (formatters[key] = new Intl.DateTimeFormat("en-GB", Object.assign({ timeZone: "UTC" }, opts)));
    return f.format(new Date(iso + "T12:00:00Z"));
  }
  function overview() { return state.view === "all" || state.view === "year"; }

  // State <-> address, so every view can be linked to and the browser's back button works.
  function fromQuery(search) {
    var q = new URLSearchParams(search);
    var view = VIEWS.some(function (v) { return v[0] === q.get("view"); }) ? q.get("view") : "all";
    var date = C.trainingAnchor(q.get("date"), today, start);
    if (q.get("view") === "history") { view = "year"; date = start; }
    var activity = /^\d+$/.test(q.get("activity") || "") ? q.get("activity") : "";
    var page = Number(q.get("page"));
    state = { view: view, anchor: date, sport: q.get("sport") || "", runType: q.get("type") || "", activity: activity,
      page: Number.isSafeInteger(page) && page > 0 ? page : 1 };
    if (state.runType) state.sport = "Running";
  }
  function query(changes) {
    var s = Object.assign({}, state, changes), q = new URLSearchParams();
    if (s.view !== "all") q.set("view", s.view);
    if (s.view !== "all" || s.anchor !== today) q.set("date", s.anchor);
    if (s.sport) q.set("sport", s.sport);
    if (s.runType) q.set("type", s.runType);
    if (s.activity) q.set("activity", s.activity);
    if (s.page > 1 && !("view" in changes || "sport" in changes)) q.set("page", s.page);
    var text = q.toString();
    return text ? "?" + text : location.pathname;
  }

  function range() {
    var r = C.rangeOf(state.view, state.anchor);
    if (r.from < start) r.from = start;
    if (state.view === "year" && r.to > today) r.to = today;
    return r;
  }
  function within(r) { return function (a) { return a.date >= r.from && a.date <= r.to; }; }
  function matches(a) { return (!state.sport || a.group === state.sport) && (!state.runType || a.runType === state.runType); }

  function rangeLabel(r) {
    if (state.view === "year") return r.from.slice(0, 4);
    if (state.view === "month") return day(r.from, { month: "long", year: "numeric" });
    var sameMonth = r.from.slice(0, 7) === r.to.slice(0, 7);
    return day(r.from, sameMonth ? { day: "numeric" } : { day: "numeric", month: "short" }) + " – " + day(r.to, { day: "numeric", month: "short", year: "numeric" });
  }

  function pills(selector, key, options, swatch) {
    $(selector).innerHTML = options.map(function (o) {
      var on = state[key] === o[0];
      return '<button type="button" class="pf-pill' + (on ? " is-active" : "") + '" data-set="' + key + '" data-value="' + esc(o[0]) + '" aria-pressed="' + on + '">' +
        (swatch && o[0] ? '<i class="pf-swatch pf-swatch--run-' + o[0] + '"></i>' : "") + esc(o[1]) + "</button>";
    }).join("");
  }

  function renderFilters(r, period) {
    pills("[data-views]", "view", VIEWS);
    $("[data-range-label]").textContent = rangeLabel(r);
    $('[data-step="-1"]').disabled = r.from <= start;
    $('[data-step="1"]').disabled = r.to >= today;
    pills("[data-sports]", "sport", [["", "All"]].concat(C.sportSplit(period).map(function (g) { return [g.label, g.label]; })));
    var runTypes = state.sport === "Running" || state.sport === "" ? C.runTypeSplit(period) : [];
    $("[data-run-types]").hidden = !runTypes.length;
    pills("[data-run-types]", "runType", [["", "All runs"]].concat(runTypes.map(function (g) { return [g.type, g.label]; })), true);
  }

  // The previous week or month; cut to the same number of days while the current one is still running.
  function previous(r) {
    var p = C.rangeOf(state.view, C.shiftAnchor(state.view, state.anchor, -1));
    if (r.to > today) p.to = C.addDays(p.from, C.dailyVolume([], r.from, today).length - 1);
    return p;
  }

  function delta(now, before) {
    if (!before) return "";
    var pct = Math.round(((now - before) / before) * 100);
    return '<span class="pf-delta pf-delta--' + (pct >= 0 ? "up" : "down") + '">' + (pct >= 0 ? "+" : "") + pct + "% vs last " + state.view + "</span>";
  }

  function renderStats(r, list) {
    var s = C.trainingSummary(list), days = C.dailyVolume(list, r.from, r.to), active = days.filter(function (d) { return d.count; }).length;
    var prev = overview() ? null : C.trainingSummary(all.filter(matches).filter(within(previous(r))));
    var weeks = days.length / 7;
    $("[data-stats]").innerHTML = stat("Sessions", fmt(s.count), active + " active of " + days.length + " days") +
      stat("Time", C.hoursMinutes(s.secs), prev ? delta(s.secs, prev.secs) : "") +
      stat("Distance", fmt(s.km) + " km", prev ? delta(s.km, prev.km) : "") +
      stat("Climbing", fmt(s.elevation) + " m") +
      stat("Per week", C.hoursMinutes(s.secs / weeks), fmt(s.km / weeks, 1) + " km") +
      stat("Longest run", s.longestRun ? C.km(Math.round(s.longestRun.km * 10) / 10) : "-", s.longestRun ? day(s.longestRun.date, { day: "numeric", month: "short" }) : "");
  }

  // Daily, weekly or monthly buckets keep the chart usable at each scale.
  function renderVolume(r, list) {
    var points;
    if (state.view === "year") {
      points = C.monthlyTraining(list, r.from, r.to).map(function (m, i, months) {
        var label = day(m.start, { month: "short", year: "numeric" });
        return { label: label, tick: i % Math.ceil(months.length / 5) ? "" : label, value: m.secs / 3600, displayValue: C.hoursMinutes(m.secs),
          detail: m.count + " sessions · " + fmt(m.km, 1) + " km", href: query({ view: "month", anchor: m.start }) };
      });
    } else if (state.view === "all") {
      var weeks = C.weeklyVolume(list, 27, r.to);
      points = weeks.map(function (w, i) {
        var label = day(w.start, { day: "numeric", month: "short" });
        return { label: "Week of " + label, tick: (weeks.length - 1 - i) % 4 ? "" : label, value: w.secs / 3600, displayValue: C.hoursMinutes(w.secs),
          detail: w.count + " sessions · " + fmt(w.km, 1) + " km", href: query({ view: "week", anchor: w.start }) };
      });
    } else {
      points = C.dailyVolume(list, r.from, r.to).map(function (d, i) {
        var label = state.view === "week" ? day(d.date, { weekday: "short" }) : String(i + 1);
        return { label: day(d.date, { weekday: "short", day: "numeric", month: "short" }), tick: state.view === "week" || i % 5 === 0 ? label : "",
          value: d.secs / 3600, displayValue: C.hoursMinutes(d.secs), detail: d.count + " sessions · " + fmt(d.km, 1) + " km" };
      });
    }
    $("[data-volume-title]").textContent = state.view === "year" ? "Hours per month" : state.view === "all" ? "Hours per week" : "Hours per day";
    PlatformCharts.bars($("[data-volume]"), points, "h", function (href) {
      history.pushState(null, "", href);
      fromQuery(location.search);
      render();
    });
  }

  function renderSplits(period, list) {
    var runs = C.runTypeSplit(state.sport && state.sport !== "Running" ? [] : list.filter(function (a) { return a.runType; }));
    $("[data-run-split]").innerHTML = PlatformCharts.donut(runs.map(function (g) {
      return { label: g.label, value: g.secs, swatch: "run-" + g.type, sub: g.count + " runs · " + fmt(g.km) + " km · " + C.hoursMinutes(g.secs), href: query({ sport: "Running", runType: g.type }) };
    }), String(runs.reduce(function (n, g) { return n + g.count; }, 0)), "runs");
    var sports = C.sportSplit(period);
    $("[data-sport-split]").innerHTML = PlatformCharts.donut(sports.map(function (g) {
      return { label: g.label, value: g.secs, sub: g.count + " sessions · " + C.hoursMinutes(g.secs) + (g.km >= 1 ? " · " + fmt(g.km) + " km" : ""), href: query({ sport: g.label, runType: "" }) };
    }), String(period.length), "sessions");
  }

  // GitHub-style calendar of the six months: one column per week, one cell per day, shaded by training time.
  function heatRange(r) {
    var end = r.from < window6.from && r.to < today ? r.to : today;
    var from = C.rangeOf("all", end).from;
    if (from < start) from = start;
    return { from: from, to: end };
  }
  function renderHeatmap(r) {
    var heat = heatRange(r), from = heat.from, end = heat.to;
    var start = C.addDays(from, -C.weekday(from));
    var days = C.dailyVolume(all.filter(matches), start, end), S = 14, L = 22, T = 16, cols = Math.ceil(days.length / 7);
    var W = L + Math.max(cols, 26) * S, H = T + 7 * S, svg = "";
    days.forEach(function (d, i) {
      if (d.date < from) return;
      var col = Math.floor(i / 7), row = i % 7, level = !d.secs ? 0 : d.secs < 1800 ? 1 : d.secs < 3600 ? 2 : d.secs < 7200 ? 3 : 4;
      if (row === 0 && (col === 0 || d.date.slice(8) <= "07")) {
        svg += '<text x="' + (L + col * S) + '" y="10" class="pf-axis">' + day(d.date, { month: "short" }) + "</text>";
      }
      svg += '<rect class="pf-heat--' + level + (d.date >= r.from && d.date <= r.to && !overview() ? " is-in" : "") + '" x="' + (L + col * S) + '" y="' + (T + row * S) +
        '" width="' + (S - 3) + '" height="' + (S - 3) + '" rx="2.5" data-day="' + d.date + '"><title>' + day(d.date, { weekday: "short", day: "numeric", month: "short" }) +
        (d.count ? " · " + C.hoursMinutes(d.secs) + " · " + d.count + " sessions" : " · rest") + "</title></rect>";
    });
    ["Mon", "Wed", "Fri"].forEach(function (name, i) { svg += '<text x="0" y="' + (T + i * 2 * S + 9) + '" class="pf-axis">' + name + "</text>"; });
    var title = "Daily training: " + day(from, { month: "short", year: "numeric" }) + " – " + day(end, { month: "short", year: "numeric" });
    $("[data-heat-title]").textContent = title;
    $("[data-heatmap]").innerHTML = '<svg viewBox="0 0 ' + W + " " + H + '" role="img" aria-label="' + esc(title) + '">' + svg + "</svg>";
  }

  function facts(a) {
    var list = [C.clock(a.moving)];
    if (a.distance) list.unshift(C.km(Math.round(a.km * 10) / 10));
    if (a.runType && a.distance) list.push(C.pace(a.moving, a.km));
    return list;
  }
  function typeTag(a) {
    return a.runType ? '<span class="pf-tag pf-tag--run-' + a.runType + '">' + C.RUN_TYPES[a.runType] + "</span>" : '<span class="pf-tag">' + esc(a.group) + "</span>";
  }
  function engagement(a) {
    var n = (a.photos || []).length;
    return (a.kudos ? '<span title="Kudos"><i class="fa-solid fa-thumbs-up"></i> ' + a.kudos + "</span>" : "") +
      (n ? '<span title="Photos"><i class="fa-solid fa-camera"></i> ' + n + "</span>" : "");
  }

  // Same row as the races list: a square (here the date), the name with key facts, and the type.
  function session(a) {
    return '<li><button type="button" class="pf-item" data-activity="' + esc(a.id) + '"><span class="pf-thumb pf-thumb--date">' + day(a.date, { weekday: "short" }) +
      "<b>" + day(a.date, { day: "numeric" }) + "</b>" + day(a.date, { month: "short" }) + '</span><span class="pf-item__body"><strong>' + esc(a.name || a.group) +
      "</strong><small>" + facts(a).join(" · ") + '</small></span><span class="pf-item__side">' + typeTag(a) + '<span class="pf-engage">' + engagement(a) + "</span></span></button></li>";
  }

  // Details open in a dialog; photos are only requested when it opens.
  function openActivity(id) {
    var a = all.filter(function (x) { return x.id === id; })[0], dialog = root.querySelector("[data-activity-dialog]");
    if (!a || !dialog) return;
    state.activity = id;
    history.replaceState(null, "", query({}));
    var photos = (a.photos || []).map(function (p) {
      return '<a data-session-photo href="' + esc(p.url) + '"><img src="' + esc(p.thumb || p.url) + '" alt="Photo from ' + esc(a.name) + '" loading="lazy" decoding="async" referrerpolicy="no-referrer"></a>';
    }).join("");
    dialog.querySelector("[data-activity-body]").innerHTML =
      '<p class="pf-meta">' + day(a.date, { weekday: "long", day: "numeric", month: "long", year: "numeric" }) + (a.time ? " · " + esc(a.time) : "") + "</p>" +
      "<h2>" + esc(a.name || a.group) + '</h2><div class="pf-tags">' + typeTag(a) + "</div>" +
      '<div class="pf-stats">' + stat("Time", C.clock(a.moving)) + stat("Distance", a.distance ? C.km(Math.round(a.km * 10) / 10) : "-", a.runType && a.distance ? C.pace(a.moving, a.km) : "") +
      stat("Climbing", a.elevation ? fmt(a.elevation) + " m" : "-") + stat("Kudos", fmt(a.kudos || 0)) + "</div>" +
      (a.text ? '<p class="pf-activity-text">' + esc(a.text).replace(/\n+/g, "<br>") + "</p>" : "") +
      (photos ? '<div class="pf-photos">' + photos + "</div>" : "") +
      '<div class="pf-actions"><a class="pf-btn pf-btn--primary" href="https://www.strava.com/activities/' + esc(a.id) + '" target="_blank" rel="noopener"><i class="fa-brands fa-strava"></i> Open on Strava</a></div>';
    if (!dialog.open) dialog.showModal();
  }

  function renderSessions(list) {
    var pages = Math.ceil(list.length / PAGE_SIZE);
    state.page = Math.min(state.page, pages || 1);
    var offset = (state.page - 1) * PAGE_SIZE;
    $("[data-summary]").textContent = list.length + (list.length === 1 ? " session" : " sessions");
    $("[data-sessions]").innerHTML = list.slice(offset, offset + PAGE_SIZE).map(session).join("") || '<li class="pf-empty">No sessions in this period.</li>';
    var nav = $("[data-pages]");
    nav.hidden = pages < 2;
    nav.innerHTML = pages < 2 ? "" : C.pageWindow(state.page, pages).map(function (n) {
      if (n === null) return '<span class="pf-pager__gap" aria-hidden="true">…</span>';
      var active = n === state.page;
      return '<a class="pf-pill' + (active ? ' is-active' : '') + '" data-page="' + n + '" href="' + esc(query({ page: n })) +
        '" aria-label="Page ' + n + '"' + (active ? ' aria-current="page"' : '') + '>' + n + '</a>';
    }).join("");
  }

  function current() { var r = range(); return { r: r, period: all.filter(within(r)) }; }

  function missingFiles() {
    var r = range(), ranges = [r, heatRange(r)];
    if (!overview()) ranges.push(previous(r));
    var files = archiveMonths.filter(function (month) {
      return ranges.some(function (period) {
        return period.from <= DATA.archiveThrough && month >= period.from.slice(0, 7) && month <= period.to.slice(0, 7);
      });
    });
    if (state.activity && archiveMonths.length && !all.some(function (a) { return a.id === state.activity; })) {
      if (!idIndex) files.push("index");
      else if (archiveMonths.includes(idIndex[state.activity])) files.push(idIndex[state.activity]);
    }
    return Array.from(new Set(files)).filter(function (key) { return !loaded.has(key); });
  }

  function loadFile(key) {
    if (pending.has(key)) return pending.get(key);
    var request = fetch("/training/history/" + key + ".json").then(function (response) {
      if (!response.ok) throw new Error("History unavailable");
      return response.json();
    }).then(function (rows) {
      if (key === "index") idIndex = rows;
      else all = all.concat(C.prepareTraining(rows, DATA.races)).sort(function (a, b) {
        return b.date.localeCompare(a.date) || b.time.localeCompare(a.time);
      });
      loaded.add(key);
    }).finally(function () { pending.delete(key); });
    pending.set(key, request);
    return request;
  }

  function render() {
    var version = ++revision, files = missingFiles(), wait = files.length > 0, status = $("[data-history-status]");
    $("[data-training-results]").hidden = Boolean(wait);
    status.hidden = !wait;
    if (wait) {
      renderFilters(range(), []);
      status.textContent = "Loading older sessions…";
      Promise.all(files.map(loadFile)).then(function () {
        if (version === revision) render();
      }).catch(function () {
        if (version === revision) status.innerHTML = 'Could not load older sessions. <button type="button" class="pf-pill" data-retry>Retry</button>';
      });
      return;
    }
    var c = current(), list = c.period.filter(matches);
    renderFilters(c.r, c.period);
    renderStats(c.r, list);
    renderVolume(c.r, list);
    renderSplits(c.period, list);
    renderHeatmap(c.r);
    renderSessions(list);
    history.replaceState(null, "", query({}));
    if (state.activity && !$("[data-activity-dialog]").open) openActivity(state.activity);
  }

  function update(changes) {
    Object.assign(state, changes, { page: 1 });
    state.anchor = C.trainingAnchor(state.anchor, today, start);
    history.replaceState(null, "", query({}));
    render();
  }

  root.addEventListener("click", function (e) {
    if (e.target.closest("[data-retry]")) { render(); return; }
    var pill = e.target.closest("[data-set]");
    if (pill) {
      var key = pill.getAttribute("data-set"), changes = {};
      changes[key] = pill.getAttribute("data-value");
      if (key === "sport" && changes.sport !== "Running") changes.runType = "";
      if (key === "runType" && changes.runType) changes.sport = "Running";
      update(changes);
      return;
    }
    var step = e.target.closest("[data-step]");
    if (step) { update({ anchor: C.shiftAnchor(state.view, state.anchor, Number(step.getAttribute("data-step"))) }); return; }
    var row = e.target.closest("[data-activity]");
    if (row) { openActivity(row.getAttribute("data-activity")); return; }
    if (e.target.closest("[data-close]") || e.target.matches("[data-activity-dialog]")) { root.querySelector("[data-activity-dialog]").close(); return; }
    var cell = e.target.closest("[data-day]");
    if (cell) { update({ view: "week", anchor: cell.getAttribute("data-day") }); return; }
    // Chart and legend links inside the page re-render in place.
    var pageLink = e.target.closest("[data-page]");
    if (pageLink) {
      if (e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return;
      e.preventDefault();
      var page = Number(pageLink.dataset.page);
      if (state.page !== page) {
        state.page = page;
        history.pushState(null, "", pageLink.href);
        renderSessions(current().period.filter(matches));
        $("[data-summary]").focus();
      }
      return;
    }
    var link = e.target.closest('a[href^="?"], a[href="' + location.pathname + '"]');
    if (link) { e.preventDefault(); fromQuery(link.getAttribute("href").replace(location.pathname, "")); render(); return; }
  });

  var dialog = $("[data-activity-dialog]"), viewingPhotos = false;
  dialog.addEventListener("click", function (event) {
    var photo = event.target.closest("[data-session-photo]");
    if (!photo || !window.Spotlight) return;
    event.preventDefault();
    var links = Array.from(dialog.querySelectorAll("[data-session-photo]"));
    // Spotlight attaches to the document body, behind an open native modal.
    viewingPhotos = true;
    dialog.close();
    window.Spotlight.show(links.map(function (link) { return { src: link.getAttribute("href") }; }), {
      index: links.indexOf(photo) + 1,
      onclose: function () { viewingPhotos = false; dialog.showModal(); photo.focus(); }
    });
  });
  dialog.addEventListener("close", function () {
    if (viewingPhotos || dialog.open) return;
    state.activity = "";
    history.replaceState(null, "", query({}));
  });

  fromQuery(location.search);
  window.addEventListener("popstate", function () { fromQuery(location.search); render(); });
  render();
  PlatformCharts.onResize($("[data-volume]"), function () {
    if ($("[data-training-results]").hidden) return;
    var c = current(); renderVolume(c.r, c.period.filter(matches));
  });
})();
