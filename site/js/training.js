// Only fetch the archive for a historical range or a deep-linked older session.
(function () {
  "use strict";

  var root = document.querySelector("[data-training]");
  var dataEl = document.getElementById("platform-data");
  if (!root || !dataEl) return;

  var C = PlatformCore, esc = PlatformCharts.esc, stat = PlatformCharts.stat, fmt = C.fmt;
  var DATA = JSON.parse(dataEl.textContent);
  var recent = C.prepareTraining(DATA.activities);
  var byId = new Map(recent.map(function (a) { return [a.id, a]; }));
  var historyMonths = new Map();
  var VIEWS = [["year", "Year"], ["month", "Month"], ["week", "Week"]], METRICS = [["time", "Time"], ["distance", "Distance"]];
  var DEFAULT_VIEW = "month", MAIN_SPORTS = 4, PAGE_SIZE = 12;
  var liftMetrics = [
    ["estimate", "Estimated 1RM", "Highest estimated 1RM per session"],
    ["weight", "Max weight", "Heaviest weight lifted per session"],
    ["volume", "Max set volume", "Highest weight × reps in a single set per session"]
  ];
  var today = new Date().toISOString().slice(0, 10);
  var window6 = C.rangeOf("all", today);
  var state = {}, archiveMonths = (DATA.archiveMonths || []).slice().sort().reverse(), pending = new Map(), idIndex, revision = 0;
  var photoIndex = null, photoRequest = null;
  // The main sports come from the embedded recent training, which never changes during a visit; every other sport,
  // including ones only found in loaded history, is "Other". So the group means the same in every period.
  var main = new Set(C.sportGroups(recent, MAIN_SPORTS).parts.map(function (g) { return g.label; }).filter(function (l) { return l !== C.OTHER; }));
  var start = archiveMonths.length ? archiveMonths[archiveMonths.length - 1] + "-01" : window6.from;
  var formatters = {};

  function $(selector) { return root.querySelector(selector); }
  function day(iso, opts) {
    var key = JSON.stringify(opts);
    var f = formatters[key] || (formatters[key] = new Intl.DateTimeFormat("en-GB", Object.assign({ timeZone: "UTC" }, opts)));
    return f.format(new Date(iso + "T12:00:00Z"));
  }
  function allYears() { return state.view === "years"; }
  function overview() { return allYears() || state.view === "year"; }

  // State <-> address, so every view can be linked to and the browser's back button works.
  function fromQuery(search) {
    var q = new URLSearchParams(search);
    var view = q.get("view") === "years" || VIEWS.some(function (v) { return v[0] === q.get("view"); }) ? q.get("view") : DEFAULT_VIEW;
    var date = C.trainingAnchor(q.get("date"), today, start);
    if (q.get("view") === "history") { view = "year"; date = start; }
    var activity = /^\d+$/.test(q.get("activity") || "") ? q.get("activity") : "";
    if (DATA.activityAliases && Object.hasOwn(DATA.activityAliases, activity)) activity = DATA.activityAliases[activity];
    var page = Number(q.get("page"));
    state = { view: view, anchor: date, sport: q.get("sport") || "", runType: q.get("type") || "", exercise: q.get("exercise") || "", activity: activity,
      metric: q.get("metric") === "distance" ? "distance" : "time", page: Number.isSafeInteger(page) && page > 0 ? page : 1 };
    if (state.sport === "HYROX training") state.sport = C.sportLabel("hyrox");
    if (state.runType) state.sport = "Running";
    state.tags = Array.from(new Set(q.getAll("tag").map(function (tag) {
      return tag.normalize().toLowerCase();
    }).filter(function (tag) {
      return tag !== "longrun" && tag !== "workout" && /^\p{L}[\p{L}\p{N}_-]*$/u.test(tag);
    })));
    state.recordExercise = q.get("recordExercise") || "";
    state.liftMetric = liftMetrics.some(function (m) { return m[0] === q.get("measure"); }) ? q.get("measure") : "estimate";
  }
  function query(changes) {
    var s = Object.assign({}, state, changes), q = new URLSearchParams();
    if (s.view !== DEFAULT_VIEW) q.set("view", s.view);
    if (s.view !== DEFAULT_VIEW || s.anchor !== today) q.set("date", s.anchor);
    if (s.sport) q.set("sport", s.sport);
    if (s.sport === "Strength" && s.exercise) q.set("exercise", s.exercise);
    if (s.sport === "Strength" && s.recordExercise) q.set("recordExercise", s.recordExercise);
    if (s.sport === "Strength" && s.liftMetric !== "estimate") q.set("measure", s.liftMetric);
    if (s.runType) q.set("type", s.runType);
    s.tags.forEach(function (tag) { q.append("tag", tag); });
    if (s.sport !== "Strength" && s.metric === "distance") q.set("metric", s.metric);
    if (s.activity) q.set("activity", s.activity);
    if (s.page > 1 && !("view" in changes || "sport" in changes)) q.set("page", s.page);
    var text = q.toString();
    return text ? "?" + text : location.pathname;
  }

  function range() {
    if (allYears()) return { from: start, to: today };
    var r = C.rangeOf(state.view, state.anchor);
    if (r.from < start) r.from = start;
    if (state.view === "year" && r.to > today) r.to = today;
    return r;
  }
  function sessionsIn(r) {
    function within(a) { return a.date >= r.from && a.date <= r.to; }
    var rows = recent.filter(within);
    // Each shard is already newest first. Read in calendar order, not request completion order.
    if (r.from <= DATA.archiveThrough) {
      var first = r.from.slice(0, 7), last = r.to.slice(0, 7);
      archiveMonths.forEach(function (month) {
        if (month >= first && month <= last && historyMonths.has(month)) {
          historyMonths.get(month).forEach(function (a) { if (within(a)) rows.push(a); });
        }
      });
    }
    return rows;
  }
  function inSport(a) { return !state.sport || (state.sport === C.OTHER ? !main.has(a.group) : a.group === state.sport); }
  function matches(a) {
    return inSport(a) && (!state.runType || a.runType === state.runType) &&
      state.tags.every(function (tag) { return a.tags && a.tags.includes(tag); });
  }

  var tagSearch = $("[data-tag-search]"), tagPanel = $("#training-tags"), tagToggle = $("[data-toggle-tags]");
  var tagCounts = new Map();
  function showTags(open) {
    tagPanel.hidden = !open;
    tagToggle.setAttribute("aria-expanded", String(open));
    tagSearch.value = "";
    if (open) {
      renderTagOptions();
      tagSearch.focus();
    } else if (!tagToggle.hidden) tagToggle.focus();
  }
  function renderTagOptions() {
    var term = tagSearch.value.trim().replace(/^#/, "").normalize().toLowerCase();
    var tags = Array.from(tagCounts.keys()).filter(function (tag) { return tag.includes(term); })
      .sort(function (a, b) { return tagCounts.get(b) - tagCounts.get(a) || a.localeCompare(b); });
    $("[data-tag-options]").innerHTML = tags.map(function (tag) {
      return '<button type="button" class="pf-pill" data-tag="' + esc(tag) + '">#' + esc(tag) + " (" + tagCounts.get(tag) + ")</button>";
    }).join("");
    $("[data-tag-hint]").textContent = tags.length ? "Sessions must match all selected tags." :
      "No matching tags. Try another search.";
  }
  function renderTags(period) {
    tagCounts.clear();
    period.filter(matches).forEach(function (a) {
      (a.tags || []).forEach(function (tag) {
        if (!state.tags.includes(tag)) tagCounts.set(tag, (tagCounts.get(tag) || 0) + 1);
      });
    });
    tagToggle.hidden = !tagCounts.size;
    if (tagToggle.hidden) showTags(false);
    var selected = $("[data-selected-tags]");
    selected.hidden = !state.tags.length;
    selected.innerHTML = state.tags.map(function (tag) {
      return '<button type="button" class="pf-pill is-active" data-tag="' + esc(tag) + '" aria-label="Remove #' + esc(tag) + '">#' + esc(tag) + " ×</button>";
    }).join("") + (state.tags.length > 1 ? '<button type="button" class="pf-pill" data-clear-tags>Clear tags</button>' : "");
    tagToggle.classList.toggle("is-active", !!state.tags.length);
    if (!tagPanel.hidden) renderTagOptions();
  }
  tagToggle.addEventListener("click", function () { showTags(tagPanel.hidden); });
  tagSearch.addEventListener("input", renderTagOptions);
  tagPanel.addEventListener("keydown", function (event) {
    if (event.key === "Escape") { event.preventDefault(); showTags(false); }
    if (event.key === "Enter" && event.target === tagSearch && !event.isComposing) {
      var choices = tagPanel.querySelectorAll("[data-tag]");
      if (choices.length === 1) choices[0].click();
    }
  });

  function dateSpan(from, to) {
    var sameMonth = from.slice(0, 7) === to.slice(0, 7);
    return day(from, sameMonth ? { day: "numeric" } : { day: "numeric", month: "short" }) + " – " + day(to, { day: "numeric", month: "short", year: "numeric" });
  }
  function weekLabel(date) {
    var week = C.isoWeek(date);
    return "Week " + week.week + ", " + week.year;
  }
  // Weeks lead with their number; the dates follow as secondary detail.
  function rangeLabel(r) {
    if (state.view === "year") return "<strong>" + r.from.slice(0, 4) + "</strong>";
    if (state.view === "month") return "<strong>" + day(r.from, { month: "long", year: "numeric" }) + "</strong>";
    var from = C.rangeOf("week", state.anchor).from;
    return "<strong>Week " + C.isoWeek(from).week + "</strong><small>" + dateSpan(from, C.addDays(from, 6)) + "</small>";
  }

  function pills(selector, key, options, swatch) {
    $(selector).innerHTML = options.map(function (o) {
      var on = state[key] === o[0];
      return '<button type="button" class="pf-pill' + (on ? " is-active" : "") + '" data-set="' + key + '" data-value="' + esc(o[0]) + '" aria-pressed="' + on + '">' +
        (swatch && o[0] ? '<i class="pf-swatch pf-swatch--run-' + o[0] + '"></i>' : "") + esc(o[1]) + "</button>";
    }).join("");
  }

  // Years work like the races page; within a year, step month by month or week by week.
  function years() {
    var out = [];
    for (var y = Number(today.slice(0, 4)); y >= Number(start.slice(0, 4)); y--) out.push(String(y));
    return out;
  }
  function renderFilters(r, groups) {
    var year = allYears() ? "years" : state.anchor.slice(0, 4);
    $("[data-years]").innerHTML = ["years"].concat(years()).map(function (y) {
      return '<button type="button" class="pf-pill' + (y === year ? " is-active" : "") + '" data-year="' + y + '" aria-pressed="' + (y === year) + '">' +
        (y === "years" ? "All years" : y) + "</button>";
    }).join("");
    pills("[data-views]", "view", VIEWS);
    $("[data-stepper]").hidden = overview();
    $("[data-range-label]").innerHTML = rangeLabel(r);
    var period = allYears() ? "All years" : state.view === "year" ? year : state.view === "week" ? weekLabel(state.anchor) :
      day(state.anchor, { month: "short", year: "numeric" });
    root.querySelectorAll("[data-best-period]").forEach(function (heading) { heading.textContent = period; });
    // Precomputed lifetime records are not scoped to free tags.
    root.querySelectorAll(".pf-records").forEach(function (table) {
      table.classList.toggle("pf-records--period-only", allYears() || state.tags.length > 0);
    });
    $('[data-step="-1"]').disabled = r.from <= start;
    $('[data-step="1"]').disabled = r.to >= today;
    var sports = [["", "All"]].concat(groups.parts.map(function (g) { return [g.label, g.label]; }));
    if (state.sport && !sports.some(function (o) { return o[0] === state.sport; })) sports.push([state.sport, state.sport]);
    pills("[data-sports]", "sport", sports);
    renderTags(groups.period);
    var strip = $("[data-sports]"), selected = strip.querySelector(".is-active");
    strip.scrollLeft = selected.offsetLeft - strip.offsetLeft - (strip.clientWidth - selected.offsetWidth) / 2;
    // Run types only make sense once running is picked.
    var runTypes = state.sport === "Running" ? C.runTypeSplit(groups.period) : [];
    if (Object.hasOwn(C.RUN_TYPES, state.runType) && !runTypes.some(function (g) { return g.type === state.runType; })) {
      runTypes.push({ type: state.runType, label: C.RUN_TYPES[state.runType] });
    }
    $("[data-run-types]").hidden = state.sport !== "Running";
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
    var s = C.trainingSummary(list), days = C.dailyVolume(list, r.from, r.to > today ? today : r.to), active = days.filter(function (d) { return d.count; }).length;
    var prev = overview() ? null : C.trainingSummary(sessionsIn(previous(r)).filter(matches));
    var weeks = days.length / 7;
    var host = $("[data-stats]"), base = stat("Sessions", fmt(s.count)) + stat("Time", C.hoursMinutes(s.secs), prev ? delta(s.secs, prev.secs) : "");
    if (state.sport === "Running") {
      host.innerHTML = base + stat("Distance", fmt(s.km) + " km", prev ? delta(s.km, prev.km) : "") + stat("Climbing", fmt(s.elevation) + " m");
    } else if (state.sport === "Strength") {
      host.innerHTML = base + stat("Working sets", "…") + stat("Lifted volume", "…");
      renderStrengthStats(host, base, list, revision);
    } else {
      host.innerHTML = base + stat("Per week", C.hoursMinutes(s.secs / weeks), fmt(s.count / weeks, 1) + " sessions/week") +
        stat("Active days", fmt(active), "of " + days.length + " days");
    }
  }

  function renderRunHighlights(r, list) {
    var panel = $("[data-run-highlights]");
    panel.hidden = state.sport !== "Running";
    if (panel.hidden) return;
    var period = C.runHighlights(list, r, today), lifetime = DATA.runHighlights && DATA.runHighlights[state.runType];
    function cell(key, point) {
      if (!point) return "—";
      var isWeek = key === "week";
      var label = isWeek ? weekLabel(point.date) : day(point.date, { day: "numeric", month: "short", year: "numeric" });
      var value = key === "elapsed" ? C.clock(point.value) : key === "elevation" ? fmt(point.value) + " m" : C.km(point.value / 1000);
      var href = isWeek ? query({ view: "week", anchor: point.date, activity: "", page: 1 }) : query({ activity: point.id });
      return '<a href="' + esc(href) + '"' + (isWeek ? "" : ' data-record-month="' + esc(point.date.slice(0, 7)) + '"') + '>' +
        esc(value) + "<small>" + esc(label) + "</small></a>";
    }
    panel.querySelector("[data-record-status]").textContent = "";
    $("[data-run-records]").innerHTML = [["distance", "Longest run"], ["elapsed", "Longest elapsed time"], ["elevation", "Most climbing"],
      ["week", "Most km in a week"]].map(function (row) {
      return '<tr><th scope="row">' + row[1] + "</th><td>" + cell(row[0], period[row[0]]) + "</td><td>" +
        (lifetime ? cell(row[0], lifetime[row[0]]) : "Unavailable") + "</td></tr>";
    }).join("");
  }

  var summaryMonths = new Map(), digests = new WeakMap();
  var recordRequest, records;
  function loadRecords() {
    if (!recordRequest) recordRequest = fetch("/training/strength/records.json").then(function (response) {
      if (!response.ok) throw new Error("Strength records: HTTP " + response.status);
      return response.json();
    }).then(function (data) { records = data; }).catch(function (error) {
      console.warn("Could not display all-time strength records:", error);
      recordRequest = null;
    });
    return recordRequest;
  }
  async function renderStrengthStats(host, base, list, version) {
    try {
      var index = loadRecords();
      var totals = await Promise.all(list.map(async function (a) {
        if (!hasStrengthDetails(a)) return null;
        var month = a.date.slice(0, 7);
        if (!summaryMonths.has(month)) {
          summaryMonths.set(month, fetch("/training/strength/summary/" + month + ".json").then(function (response) {
            if (!response.ok) throw new Error("Strength summary: HTTP " + response.status);
            return response.json();
          }).catch(function (error) { summaryMonths.delete(month); throw error; }));
        }
        var values = await Promise.all([summaryMonths.get(month), strengthDigest(a)]);
        return values[0][values[1]];
      }));
      await index;
      if (version !== revision) return;
      var known = totals.filter(Boolean), loads = known.filter(function (v) { return v.kg !== null; });
      var coverage = known.length === list.length ? "Warm-ups excluded" : "From " + known.length + " of " + list.length + " sessions";
      host.innerHTML = base + stat("Working sets", known.length ? fmt(known.reduce(function (n, v) { return n + v.sets; }, 0)) : "—", coverage) +
        stat("Lifted volume", loads.length ? fmt(loads.reduce(function (n, v) { return n + v.kg; }, 0)) + " kg" : "—",
          loads.length + " of " + list.length + " sessions with weighted reps");
      renderProgress(list, totals);
    } catch (error) {
      if (version !== revision) return;
      console.warn("Could not display strength totals:", error);
      $("[data-progress-status]").textContent = "Exercise progress unavailable.";
      host.innerHTML = base + stat("Working sets", "—", 'Unavailable · <button class="pf-pill" data-retry>Retry</button>') + stat("Lifted volume", "—", "Unavailable");
    }
  }

  var focusLifts = ["Squat (Barbell)", "Deadlift (Barbell)", "Bench Press (Barbell)", "Overhead Press (Barbell)", "Bent Over Row (Barbell)"];
  var focusLabels = ["Squat", "Deadlift", "Bench", "OHP", "Row"];
  var progressSeries = new Map(), selectedSession = "";
  function renderProgress(list, totals) {
    progressSeries = new Map();
    totals.forEach(function (summary, i) {
      Object.entries((summary && summary.lifts) || {}).forEach(function (entry) {
        if (!progressSeries.has(entry[0])) progressSeries.set(entry[0], []);
        progressSeries.get(entry[0]).push({ activity: list[i], best: entry[1] });
      });
    });
    Object.keys(records || {}).forEach(function (name) {
      if (!progressSeries.has(name)) progressSeries.set(name, []);
    });
    var names = Array.from(progressSeries.keys()).sort();
    names = focusLifts.filter(function (name) { return progressSeries.has(name); })
      .concat(names.filter(function (name) { return !focusLifts.includes(name); }));
    $("[data-progress-body]").hidden = !names.length;
    $("[data-progress-status]").innerHTML = !records ? 'All-time personal bests unavailable. <button class="pf-pill" data-retry>Retry</button>' :
      names.length ? "" : "No weighted working sets recorded.";
    if (!names.length) return;
    var fallback = names.find(function (name) { return progressSeries.get(name).length; }) || names[0];
    root.querySelectorAll("[data-exercises]").forEach(function (picker) {
      var choice = state[picker.dataset.exercises];
      renderLiftPicker(picker, names, progressSeries.has(choice) ? choice : fallback);
    });
    pills("[data-lift-metrics]", "liftMetric", liftMetrics);
    drawProgress();
    $("[data-record-panel]").hidden = false;
    drawRecords();
  }
  function renderLiftPicker(picker, names, active) {
    function buttons(group) {
      return '<div class="pf-pills">' + group.map(function (name) {
        var index = focusLifts.indexOf(name), on = name === active;
        return '<button type="button" class="pf-pill' + (on ? " is-active" : "") + '" data-lift="' + esc(name) +
          '" aria-pressed="' + on + '">' + esc(index < 0 ? name : focusLabels[index]) + '</button>';
      }).join("") + "</div>";
    }
    var more = names.slice(5);
    picker.innerHTML = buttons(names.slice(0, 5)) + (more.length ?
      "<details" + (more.includes(active) ? " open" : "") + "><summary>More exercises (" + more.length +
      ")</summary>" + buttons(more) + "</details>" : "");
  }
  function setLabel(s) { return s.weight + " " + s.weightUnit + " × " + s.reps + (s.reps === 1 ? " rep" : " reps"); }
  function recordCell(point) {
    if (!point) return "—";
    return '<a data-record-month="' + esc(point.date.slice(0, 7)) + '" href="' + esc(query({ activity: point.id })) + '">' + fmt(point.kg, 1) + ' kg<small>' +
      esc(setLabel(point.set)) + '<br>' + esc(day(point.date, { day: "numeric", month: "short", year: "numeric" })) + "</small></a>";
  }
  function drawRecords() {
    $("[data-record-panel] [data-record-status]").textContent = "";
    var lift = $('[data-record-panel] [data-lift][aria-pressed="true"]').dataset.lift;
    var rows = progressSeries.get(lift), lifetime = records && Object.hasOwn(records, lift) ? records[lift] : {};
    $("[data-record-lift]").textContent = lift;
    $("[data-records]").innerHTML = liftMetrics.map(function (m) {
      var winner;
      rows.forEach(function (row) {
        var point = row.best[m[0]];
        if (point && (!winner || point.kg > winner.kg)) winner = Object.assign({}, point, { id: row.activity.id, date: row.activity.date });
      });
      return "<tr><th scope=\"row\">" + m[1] + "</th><td>" + recordCell(winner) + "</td><td>" +
        (records ? recordCell(lifetime[m[0]]) : "Unavailable") + "</td></tr>";
    }).join("");
  }
  function drawProgress() {
    var active = $('[data-progress] [data-lift][aria-pressed="true"]');
    var rows = active && progressSeries.get(active.dataset.lift), measure = state.liftMetric;
    if (!rows || $("[data-progress]").hidden || $("[data-progress-body]").hidden) return;
    rows = rows.filter(function (row) { return row.best[measure]; }).reverse().map(function (row) {
      return { activity: row.activity, best: row.best[measure] };
    });
    $("[data-current-lift]").textContent = active.dataset.lift;
    $("[data-progress-caption]").textContent = liftMetrics.find(function (m) { return m[0] === measure; })[2];
    $("[data-epley]").hidden = measure !== "estimate";
    if (!rows.length) {
      $("[data-progress-chart]").replaceChildren();
      $("[data-progress-set]").textContent = measure === "estimate" ? "No weighted sets of 1–10 reps in this period." : "No weighted sets in this period.";
      return;
    }
    function select(id) {
      var row = rows.find(function (p) { return p.activity.id === id; }) || rows[rows.length - 1];
      selectedSession = row.activity.id;
      $("[data-progress-chart]").querySelectorAll(".pf-bar").forEach(function (bar, i) {
        bar.setAttribute("aria-pressed", String(rows[i] === row));
      });
      var set = row.best.set;
      var calc = measure === "estimate" && set.reps > 1 ? set.weight + " " + set.weightUnit + " × (1 + " + set.reps + "/30)" : setLabel(set);
      $("[data-progress-set]").innerHTML = "<span><strong>" + esc(day(row.activity.date, { month: "short", day: "numeric", year: "numeric" })) +
        "</strong> · Set " + esc(set.number) + ": " + esc(calc) + " → " + fmt(row.best.kg, 1) +
        ' kg</span><button type="button" class="pf-pill" data-activity="' + esc(row.activity.id) + '">Open session</button>';
    }
    var points = rows.map(function (row, i) {
      var label = day(row.activity.date, { day: "numeric", month: "short" }), set = row.best.set;
      return { label: label, tick: i % Math.ceil(rows.length / 5) === 0 ? label : "", value: row.best.kg,
        displayValue: fmt(row.best.kg, 1) + " kg", detail: setLabel(set),
        href: row.activity.id };
    });
    PlatformCharts.bars($("[data-progress-chart]"), points, "kg", select);
    select(selectedSession);
  }
  function chooseLift(event) {
    var button = event.target.closest("[data-lift]");
    var key = event.currentTarget.dataset.exercises;
    if (!button || button.dataset.lift === state[key]) return;
    state[key] = button.dataset.lift;
    event.currentTarget.querySelectorAll("[data-lift]").forEach(function (item) {
      item.classList.toggle("is-active", item === button);
      item.setAttribute("aria-pressed", String(item === button));
    });
    if (key === "exercise") {
      selectedSession = "";
      drawProgress();
    }
    drawRecords();
    var c = current();
    renderLinkedViews(c, c.period.filter(matches));
  }
  root.querySelectorAll("[data-exercises]").forEach(function (picker) {
    picker.addEventListener("click", chooseLift);
  });

  function openWeek(href) {
    history.pushState(null, "", href);
    fromQuery(location.search);
    render();
  }

  function renderHybrid(r, list) {
    var panel = $("[data-hybrid]"), daily = state.view === "week";
    panel.hidden = Boolean(state.sport) || allYears();
    if (panel.hidden) return;
    var labels = ["Running", "Strength", C.sportLabel("hyrox")], totals = [0, 0, 0];
    var end = daily || r.to < today ? r.to : today, lastMonth = "";
    var points = C.hybridVolume(list, r.from, end, daily).map(function (bucket) {
      var from = daily || bucket.start >= r.from ? bucket.start : r.from;
      var values = [bucket.running, bucket.strength, bucket.conditioning], sum = 0;
      var detail = values.map(function (secs, i) {
        totals[i] += secs;
        sum += secs;
        return labels[i] + " " + C.hoursMinutes(secs);
      }).join("\n");
      var tick = daily ? day(from, { weekday: "short" }) : "W" + C.isoWeek(from).week;
      if (overview()) {
        var month = from.slice(5, 7);
        tick = month !== lastMonth && Number(month) % 2 ? day(from, { month: "short" }) : "";
        lastMonth = month;
      }
      var to = C.addDays(bucket.start, 6);
      var label = daily ? day(from, { weekday: "short", day: "numeric", month: "short" }) : dateSpan(from, to > end ? end : to);
      return { label: label, tick: tick, detail: detail, value: sum / 3600,
        segments: values.map(function (secs) { return secs / 3600; }), displayValue: C.hoursMinutes(sum),
        href: daily ? null : query({ view: "week", anchor: from }) };
    });
    panel.hidden = !daily && !totals.some(Boolean);
    if (panel.hidden) return;
    $("[data-hybrid-unit]").textContent = daily ? "Hours per day" : "Hours per week";
    $("[data-hybrid-hint]").textContent = daily ? "Select a day for the breakdown." : "Select a bar to open the full week.";
    $("[data-hybrid-legend]").innerHTML = labels.map(function (label, i) {
      return '<li><i style="background:' + PlatformCharts.palette[i] + '"></i><strong>' + label + " · " + C.hoursMinutes(totals[i]) + "</strong></li>";
    }).join("");
    PlatformCharts.bars($("#hybrid-chart"), points, "h", openWeek);
  }

  // Drill from annual totals into a year, then from weekly totals into a week.
  function renderVolume(r, list) {
    var strength = state.sport === "Strength", distance = state.metric === "distance";
    function point(b, label, tick, prefix, href) {
      return { label: label, tick: tick, value: distance ? b.km : b.secs / 3600, displayValue: distance ? fmt(b.km, 1) + " km" : C.hoursMinutes(b.secs),
        detail: prefix + b.count + " sessions" + (strength ? "" : " · " + (distance ? C.hoursMinutes(b.secs) : fmt(b.km, 1) + " km")), href: href };
    }
    var points;
    if (allYears()) {
      points = years().reverse().map(function (year) {
        var total = C.trainingSummary(list.filter(function (a) { return a.date.startsWith(year); }));
        return point(total, year, year.slice(2), "", query({ view: "year", anchor: year + "-01-01", activity: "" }));
      });
    } else if (state.view === "year") {
      var first = C.addDays(r.from, -C.weekday(r.from)), count = Math.ceil(((Date.parse(r.to) - Date.parse(first)) / 864e5 + 1) / 7), lastMonth = "";
      points = C.weeklyVolume(list, count, r.to).map(function (w) {
        var shown = w.start < r.from ? r.from : w.start, month = shown.slice(5, 7), tick = "";
        if (month !== lastMonth) { tick = Number(month) % 2 ? day(shown, { month: "short" }) : ""; lastMonth = month; }
        return point(w, "Week " + C.isoWeek(w.start).week, tick, dateSpan(w.start, C.addDays(w.start, 6)) + " · ", query({ view: "week", anchor: shown }));
      });
    } else {
      points = C.dailyVolume(list, r.from, r.to).map(function (d, i) {
        var label = state.view === "week" ? day(d.date, { weekday: "short" }) : String(i + 1);
        return point(d, day(d.date, { weekday: "short", day: "numeric", month: "short" }), state.view === "week" || i % 5 === 0 ? label : "", "");
      });
    }
    $("[data-metric]").hidden = strength;
    if (!strength) pills("[data-metric]", "metric", METRICS);
    $("[data-volume-title]").textContent = (distance ? "Distance" : "Time") + " per " + (allYears() ? "year" : state.view === "year" ? "week" : "day");
    PlatformCharts.bars($("[data-volume]"), points, distance ? "km" : "h", openWeek);
    renderHybrid(r, list);
  }

  // Sports first, then run types: each step down the page is more specific, and both follow the filters.
  function renderSplits(groups, list) {
    var sports = state.sport ? C.sportSplit(list) : C.sportGroups(list, MAIN_SPORTS, groups.other).parts;
    $("[data-sport-split]").innerHTML = PlatformCharts.donut(sports.map(function (g) {
      return { label: g.label, value: g.secs, sub: g.count + " sessions · " + C.hoursMinutes(g.secs) + (g.label !== "Strength" && g.km >= 1 ? " · " + fmt(g.km) + " km" : ""), href: query({ sport: g.label, runType: "" }) };
    }), String(list.length), "sessions");
    var runPanel = $("[data-run-panel]");
    runPanel.hidden = Boolean(state.sport) && state.sport !== "Running";
    var runs = C.runTypeSplit(runPanel.hidden ? [] : list);
    $("[data-run-split]").innerHTML = PlatformCharts.donut(runs.map(function (g) {
      return { label: g.label, value: g.secs, swatch: "run-" + g.type, sub: g.count + " runs · " + fmt(g.km) + " km · " + C.hoursMinutes(g.secs), href: query({ sport: "Running", runType: g.type }) };
    }), String(runs.reduce(function (n, g) { return n + g.count; }, 0)), "runs");
  }

  // GitHub-style calendar of the year, or of the six months up to a month or week: one column per week, one cell per day.
  function heatRange(r) {
    if (state.view === "year") return { from: r.from, to: r.to };
    var end = r.from < window6.from && r.to < today ? r.to : today;
    var from = C.rangeOf("all", end).from;
    if (from < start) from = start;
    return { from: from, to: end };
  }
  function renderHeatmap(r) {
    $(".pf-heatpanel").hidden = allYears();
    if (allYears()) return;
    var heat = heatRange(r), from = heat.from, end = heat.to;
    var start = C.addDays(from, -C.weekday(from));
    var days = C.dailyVolume(sessionsIn(heat).filter(matches), start, end), S = 14, L = 22, T = 16, cols = Math.ceil(days.length / 7);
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
    var list = [C.clock(a.elapsed)];
    if (a.distance) list.unshift(C.km(Math.round(a.km * 10) / 10));
    if (a.runType && a.distance) list.push(C.pace(a.elapsed, a.km));
    return list;
  }
  function typeTag(a) {
    var type = a.runType ? '<span class="pf-tag pf-tag--run-' + a.runType + '">' + C.RUN_TYPES[a.runType] + "</span>" : '<span class="pf-tag">' + esc(a.group) + "</span>";
    return type + (a.commute === true ? '<span class="pf-tag pf-tag--commute">Commute</span>' : "");
  }
  function engagement(a) {
    var n = a.photos ? a.photos.length : a.photo_count || 0;
    return (a.likes ? '<span title="Likes"><i class="fa-solid fa-thumbs-up"></i> ' + a.likes + "</span>" : "") +
      (n ? '<span title="Photos"><i class="fa-solid fa-camera"></i> ' + n + "</span>" : "");
  }

  // Same row as the races list: a square (here the date), the name with key facts, and the type.
  function session(a) {
    var tags = (a.tags || []).map(function (tag) {
      return '<button type="button" class="pf-tag" data-tag="' + esc(tag) + '" aria-pressed="' + state.tags.includes(tag) + '">#' + esc(tag) + "</button>";
    }).join("");
    return '<li><button type="button" class="pf-item" data-activity="' + esc(a.id) + '"><span class="pf-thumb pf-thumb--date">' + day(a.date, { weekday: "short" }) +
      "<b>" + day(a.date, { day: "numeric" }) + "</b>" + day(a.date, allYears() ? { month: "short", year: "2-digit" } : { month: "short" }) + '</span><span class="pf-item__body"><strong>' + esc(a.name || a.group) +
      "</strong><small>" + facts(a).join(" · ") + '</small></span><span class="pf-item__side">' + typeTag(a) + '<span class="pf-engage">' + engagement(a) + "</span></span></button>" +
      (tags ? '<div class="pf-tags pf-session-tags">' + tags + "</div>" : "") + "</li>";
  }

  // Details open in a dialog. Recent sessions only embed a photo count; their photos are fetched on the first open.
  function loadPhotos() {
    photoRequest = photoRequest || fetch("/training/photos.json").then(function (response) {
      if (!response.ok) throw new Error("Photos unavailable");
      return response.json();
    }).then(function (index) { photoIndex = index; }).catch(function (error) {
      console.warn("Could not load session photos:", error);
      photoRequest = null;
    });
    return photoRequest;
  }
  function photoGallery(a) {
    var photos = (a.photos || (photoIndex && photoIndex[a.id]) || []).map(function (p) {
      return '<a data-session-photo href="' + esc(p.url) + '"><img src="' + esc(p.thumb || p.url) + '" alt="Photo from ' + esc(a.name) + '" loading="lazy" decoding="async" referrerpolicy="no-referrer"></a>';
    }).join("");
    return photos ? '<div class="pf-photos">' + photos + "</div>" : "";
  }
  function strengthSet(set) {
    if (set.raw) return '<li class="pf-lift__raw">' + esc(set.raw) + " (unrecognized format)</li>";
    var parts = [];
    if (set.weight !== undefined) parts.push(set.weight + " " + set.weightUnit);
    if (set.reps !== undefined) parts.push(set.reps + (set.reps === 1 ? " rep" : " reps"));
    if (set.distance !== undefined) parts.push(set.distance + " " + set.distanceUnit);
    if (set.seconds !== undefined) parts.push(set.seconds + " s");
    var labels = "";
    if (set.type) labels += '<span class="pf-tag pf-lift__type">' + esc(set.type) + "</span>";
    if (set.rpe !== undefined) labels += '<span class="pf-tag pf-lift__rpe">RPE ' + esc(set.rpe) + "</span>";
    return '<li><span class="pf-lift__index"><span class="sr-only">Set </span>' + esc(set.number) +
      '</span><strong>' + esc(parts.join(set.reps !== undefined ? " × " : " · ")) + "</strong>" +
      (labels ? '<span class="pf-tags">' + labels + "</span>" : "") + "</li>";
  }

  function structuredDescription(workout, original) {
    if (workout.status === "unparsed") return '<p class="pf-note">Set format not recognized. Original description:</p>' + original;
    return (workout.status === "partial" ? '<p class="pf-note">Some sets could not be read.</p>' : "") +
      workout.exercises.map(function (exercise) {
        var count = exercise.sets.length;
        return '<section class="pf-lift"><header><i class="fa-solid fa-dumbbell" aria-hidden="true"></i><h3>' +
          esc(exercise.name) + '</h3><small>' + count + (count === 1 ? " set" : " sets") + "</small></header><ul>" +
          exercise.sets.map(strengthSet).join("") + "</ul></section>";
      }).join("") + (original ? '<details class="pf-lift-source"><summary>Original description</summary>' + original + "</details>" : "");
  }

  var strengthMonths = new Map(), pendingDetails = new WeakMap(), readyDetails = new WeakMap();
  function hasStrengthDetails(a) {
    return a.strength_digest || (a.source !== "garmin" && (a.text || a.description));
  }
  function strengthDigest(a) {
    if (a.strength_digest) return a.strength_digest;
    if (!digests.has(a)) {
      var bytes = new TextEncoder().encode(a.text || a.description);
      digests.set(a, crypto.subtle.digest("SHA-256", bytes).then(function (hash) {
        return Array.from(new Uint8Array(hash), function (b) { return b.toString(16).padStart(2, "0"); }).join("");
      }).catch(function (error) { digests.delete(a); throw error; }));
    }
    return digests.get(a);
  }
  function prepareStrengthDetails(a) {
    if (pendingDetails.has(a)) return pendingDetails.get(a);
    var month = a.date.slice(0, 7);
    if (!strengthMonths.has(month)) {
      strengthMonths.set(month, fetch("/training/strength/" + month + ".json").then(function (response) {
        if (!response.ok) throw new Error("Strength details: HTTP " + response.status);
        return response.json();
      }).catch(function (error) { strengthMonths.delete(month); throw error; }));
    }
    var pending = strengthMonths.get(month).then(async function (entries) {
      var entry = entries[a.id];
      // An old page can fetch a newer deployment. Never pair it with different sets.
      if (a.strength_digest && !entry) throw new Error("Strength details missing");
      if (entry && await strengthDigest(a) !== entry.digest) throw new Error("Strength details do not match this session");
      var workout = entry ? entry.workout : null;
      readyDetails.set(a, workout);
      return workout;
    }).finally(function () { pendingDetails.delete(a); });
    pendingDetails.set(a, pending);
    return pending;
  }
  async function showStrengthDetails(a, target, original) {
    try {
      var workout = await prepareStrengthDetails(a);
      if (target.isConnected) target.innerHTML = workout ? structuredDescription(workout, original) : original;
    } catch (error) {
      console.warn("Could not display structured strength details:", error);
      if (target.isConnected) target.innerHTML = '<p class="pf-note">Exercise details unavailable.' +
        (original ? " Original description:" : "") + '</p>' + original;
    }
  }

  function openActivity(id) {
    var a = byId.get(id), dialog = root.querySelector("[data-activity-dialog]");
    if (!a || !dialog) return;
    state.activity = id;
    history.replaceState(null, "", query({}));
    var body = dialog.querySelector("[data-activity-body]");
    var activityUrl = C.garminUrl(a.url);
    var strength = root.hasAttribute("data-structured-strength") && a.group === "Strength";
    var text = a.text || a.description;
    var original = text ? '<p class="pf-activity-text">' + esc(text).replace(/\r?\n/g, "<br>") + "</p>" : "";
    var waiting = strength && hasStrengthDetails(a) && !readyDetails.has(a);
    var workout = readyDetails.get(a);
    var gallery = !a.photos && a.photo_count ? '<div data-gallery></div>' : photoGallery(a);
    body.innerHTML =
      '<p class="pf-meta">' + day(a.date, { weekday: "long", day: "numeric", month: "long", year: "numeric" }) + (a.time ? " · " + esc(a.time) : "") + "</p>" +
      "<h2>" + esc(a.name || a.group) + '</h2><div class="pf-tags">' + typeTag(a) + "</div>" +
      '<div class="pf-stats">' + stat("Elapsed time", C.clock(a.elapsed), a.moving == null ? "" : "Moving " + C.clock(a.moving)) +
      (strength ? "" : stat("Distance", a.distance ? C.km(Math.round(a.km * 10) / 10) : "-", a.runType && a.distance ? C.pace(a.elapsed, a.km) : "") +
      stat("Climbing", a.elevation ? fmt(a.elevation) + " m" : "-")) + stat("Likes", fmt(a.likes || 0)) + "</div>" +
      (a.group === "Strength" ? gallery : "") +
      (text || waiting || workout ? '<div data-description>' + (waiting ? '<p class="pf-note" role="status">Loading exercises…</p>' :
        workout ? structuredDescription(workout, original) : original) + "</div>" : "") +
      (a.group === "Strength" ? "" : gallery) +
      (activityUrl ? '<div class="pf-actions" data-session-footer><a class="pf-btn pf-btn--primary" href="' + esc(activityUrl) + '" target="_blank" rel="noopener"><i class="fa-solid fa-up-right-from-square"></i> Open on Garmin Connect</a></div>' : "");
    if (!dialog.open) dialog.showModal();
    dialog.scrollTop = 0;
    var slot = body.querySelector("[data-gallery]");
    if (slot) {
      // Replace only this session's placeholder, preserving focus while the gallery loads.
      loadPhotos().then(function () {
        if (slot.isConnected) slot.outerHTML = photoGallery(a) ||
          '<p class="pf-note">Photos unavailable.' + (activityUrl ? " Open on Garmin Connect to view the session." : "") + "</p>";
      });
    }
    if (waiting) showStrengthDetails(a, body.querySelector("[data-description]"), original);
  }

  function renderSessions(list) {
    var pages = Math.ceil(list.length / PAGE_SIZE);
    state.page = Math.min(state.page, pages || 1);
    var offset = (state.page - 1) * PAGE_SIZE;
    $("[data-summary]").textContent = list.length + (list.length === 1 ? " session" : " sessions");
    var visible = list.slice(offset, offset + PAGE_SIZE);
    $("[data-sessions]").innerHTML = visible.map(session).join("") || (state.tags.length ?
      '<li class="pf-empty">No sessions match all selected tags. Remove a tag or choose another period.</li>' :
      '<li class="pf-empty">No sessions in this period.</li>');
    if (root.hasAttribute("data-structured-strength")) visible.forEach(function (a) {
      if (a.group === "Strength" && hasStrengthDetails(a) && !readyDetails.has(a) && !pendingDetails.has(a)) {
        prepareStrengthDetails(a).catch(function (error) { console.warn("Could not preload strength details:", error); });
      }
    });
    var nav = $("[data-pages]");
    nav.hidden = pages < 2;
    nav.innerHTML = pages < 2 ? "" : C.pageWindow(state.page, pages).map(function (n) {
      if (n === null) return '<span class="pf-pager__gap" aria-hidden="true">…</span>';
      var active = n === state.page;
      return '<a class="pf-pill' + (active ? ' is-active' : '') + '" data-page="' + n + '" href="' + esc(query({ page: n })) +
        '" aria-label="Page ' + n + '"' + (active ? ' aria-current="page"' : '') + '>' + n + '</a>';
    }).join("");
  }

  function current() {
    var r = range(), period = sessionsIn(r);
    var other = C.sportSplit(period).map(function (g) { return g.label; }).filter(function (l) { return !main.has(l); });
    var groups = C.sportGroups(period, MAIN_SPORTS, other);
    groups.period = period;
    return { r: r, period: period, groups: groups };
  }

  function missingFiles() {
    var r = range(), ranges = [r, heatRange(r)];
    if (!overview()) ranges.push(previous(r));
    var files = archiveMonths.filter(function (month) {
      return ranges.some(function (period) {
        return period.from <= DATA.archiveThrough && month >= period.from.slice(0, 7) && month <= period.to.slice(0, 7);
      });
    });
    if (state.activity && archiveMonths.length && !byId.has(state.activity)) {
      if (!idIndex) files.push("index");
      else if (archiveMonths.includes(idIndex[state.activity])) files.push(idIndex[state.activity]);
    }
    return Array.from(new Set(files)).filter(function (key) { return !historyMonths.has(key); });
  }

  function loadFile(key) {
    if (pending.has(key)) return pending.get(key);
    var request = fetch("/training/history/" + key + ".json").then(function (response) {
      if (!response.ok) throw new Error("History unavailable");
      return response.json();
    }).then(function (rows) {
      if (key === "index") idIndex = rows;
      else {
        var month = C.prepareTraining(rows);
        month.forEach(function (a) { byId.set(a.id, a); });
        historyMonths.set(key, month);
      }
    }).finally(function () { pending.delete(key); });
    pending.set(key, request);
    return request;
  }

  function render() {
    if (state.sport === "Strength") state.metric = "time";
    var version = ++revision, files = missingFiles(), wait = files.length > 0, status = $("[data-history-status]");
    $("[data-training-results]").hidden = Boolean(wait);
    status.hidden = !wait;
    if (wait) {
      renderFilters(range(), { parts: [], other: [], period: [] });
      status.textContent = "Loading older sessions…";
      Promise.all(files.map(loadFile)).then(function () {
        if (version === revision) render();
      }).catch(function () {
        if (version === revision) status.innerHTML = 'Could not load older sessions. <button type="button" class="pf-pill" data-retry>Retry</button>';
      });
      return;
    }
    var c = current(), list = c.period.filter(matches);
    $("[data-progress]").hidden = state.sport !== "Strength";
    $("[data-progress-body]").hidden = true;
    $("[data-record-panel]").hidden = true;
    $("[data-progress-status]").textContent = "Loading exercise progress…";
    renderFilters(c.r, c.groups);
    renderStats(c.r, list);
    renderRunHighlights(c.r, list);
    renderHeatmap(c.r);
    renderLinkedViews(c, list);
    if (state.activity && !$("[data-activity-dialog]").open) openActivity(state.activity);
  }

  function renderLinkedViews(c, list) {
    renderVolume(c.r, list);
    renderSplits(c.groups, list);
    renderSessions(list);
    history.replaceState(null, "", query({}));
  }

  function update(changes) {
    Object.assign(state, changes, { page: 1 });
    state.anchor = C.trainingAnchor(state.anchor, today, start);
    history.replaceState(null, "", query({}));
    render();
  }

  async function openRecord(event) {
    var link = event.target.closest("[data-record-month]");
    if (!link || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    var id = new URL(link.href).searchParams.get("activity"), status = link.closest("article").querySelector("[data-record-status]");
    link.focus();
    status.textContent = "";
    if (!byId.has(id)) {
      status.textContent = "Loading session…";
      try {
        if (!historyMonths.has(link.dataset.recordMonth)) await loadFile(link.dataset.recordMonth);
        if (!byId.has(id)) throw new Error("Session missing from archive");
      } catch (error) {
        console.warn("Could not load record session:", error);
        if (link.isConnected) status.textContent = "Session unavailable. Select the result to retry.";
        return;
      }
      if (!link.isConnected) return;
      status.textContent = "";
      if (document.activeElement !== link) return;
    }
    openActivity(id);
  }
  $("[data-records]").addEventListener("click", openRecord);
  $("[data-run-records]").addEventListener("click", openRecord);

  root.addEventListener("click", function (e) {
    if (e.target.closest("[data-record-month]")) return;
    if (e.target.closest("[data-retry]")) { render(); return; }
    var tagButton = e.target.closest("[data-tag]");
    if (tagButton || e.target.closest("[data-clear-tags]")) {
      var tag = tagButton && tagButton.dataset.tag;
      var tags = !tag ? [] : state.tags.includes(tag) ? state.tags.filter(function (t) { return t !== tag; }) : state.tags.concat(tag);
      tagSearch.value = "";
      update({ tags: tags });
      if (!tagPanel.hidden) tagSearch.focus();
      else if (!tagToggle.hidden) tagToggle.focus();
      else ($("[data-selected-tags] button") || $("[data-sports] .is-active")).focus();
      return;
    }
    var yearPill = e.target.closest("[data-year]");
    if (yearPill) {
      var y = yearPill.getAttribute("data-year");
      if (y === "years") { update({ view: "years" }); return; }
      update({ view: "year", anchor: y === today.slice(0, 4) ? today : y + "-12-31" });
      return;
    }
    var pill = e.target.closest("[data-set]");
    if (pill) {
      var key = pill.getAttribute("data-set"), changes = {};
      changes[key] = pill.getAttribute("data-value");
      if (key === "liftMetric") {
        state.liftMetric = changes.liftMetric;
        state.exercise = $('[data-progress] [data-lift][aria-pressed="true"]').dataset.lift;
        $("[data-lift-metrics]").querySelectorAll("button").forEach(function (item) {
          item.classList.toggle("is-active", item === pill);
          item.setAttribute("aria-pressed", String(item === pill));
        });
        drawProgress();
        drawRecords();
        var c = current();
        renderLinkedViews(c, c.period.filter(matches));
        return;
      }
      if (key === "metric") {
        // Re-render everything so every generated link keeps the measure; the page stays put.
        state.metric = changes.metric;
        render();
        return;
      }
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
    drawProgress();
  });
})();
