// Home dashboard: season view (year dependent) and all-time view (year independent).
(function () {
  "use strict";

  var root = document.querySelector("[data-dashboard]");
  var dataEl = document.getElementById("platform-data");
  if (!root || !dataEl) return;

  var C = PlatformCore, esc = PlatformCharts.esc, fmt = C.fmt;
  var DATA = JSON.parse(dataEl.textContent);
  var races = C.prepareRaces(DATA.races);
  var years = C.years(races);
  var MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  var INTEL = "/races/#";
  var RACES = "/races/";
  var state = { year: years[0] };

  function $(selector) { return root.querySelector(selector); }
  function html(selector, markup) { var el = $(selector); if (el) el.innerHTML = markup; }

  function delta(current, previous, label) {
    if (!previous) return "&nbsp;";
    var pct = Math.round(((current - previous) / previous) * 100);
    return '<span class="pf-delta pf-delta--' + (pct >= 0 ? "up" : "down") + '">' + (pct >= 0 ? "+" : "") + pct + "% vs " + label + "</span>";
  }

  // Each KPI links to the races page with the same selection.
  function kpis(s, href, prev, prevLabel) {
    var p = prev && prev.count ? prev : null;
    return [
      { icon: "fa-medal", label: "Races", value: fmt(s.count), sub: s.ultra + " ultra · " + s.marathon + " marathon · " + s.half + " half", delta: p ? delta(s.count, p.count, prevLabel) : "" },
      { icon: "fa-route", label: "Distance", value: fmt(s.km) + " km", delta: p ? delta(s.km, p.km, prevLabel) : "" },
      { icon: "fa-stopwatch", label: "Time", value: C.hoursMinutes(s.secs), delta: p ? delta(s.secs, p.secs, prevLabel) : "" },
      { icon: "fa-mountain", label: "Climbing", value: fmt(s.elevation) + " m", delta: p ? delta(s.elevation, p.elevation, prevLabel) : "" }
    ].map(function (k) {
      return '<a class="pf-kpi" href="' + href + '"><p class="pf-kpi__label"><i class="fa-solid ' + k.icon + '"></i> ' + k.label +
        '<i class="fa-solid fa-arrow-right pf-kpi__go" aria-hidden="true"></i></p><p class="pf-kpi__value">' + k.value +
        '</p><p class="pf-kpi__sub">' + (k.sub || k.delta || "&nbsp;") + (k.sub && k.delta ? "<br>" + k.delta : "") + "</p></a>";
    }).join("");
  }

  function pills() {
    html("[data-year-pills]", years.map(function (y) {
      return '<button type="button" class="pf-pill' + (y === state.year ? " is-active" : "") + '" data-year="' + y + '" aria-pressed="' + (y === state.year) + '">' + y + "</button>";
    }).join(""));
  }

  function seasonChart(list) {
    var points = C.monthlyVolume(list).map(function (m) {
      return { label: MONTHS[m.month], value: m.km, detail: m.races.map(function (r) { return r.name; }).join(", "), href: m.races.length ? RACES + "?year=" + state.year : "" };
    });
    PlatformCharts.bars($("[data-season-chart]"), points, "km");
  }

  function seasonMix(list) {
    var parts = C.mix(list).map(function (m) {
      return { label: m.label, value: m.count, figure: m.count, swatch: m.type, sub: fmt(m.km) + " km", href: RACES + "?year=" + state.year + "&type=" + m.type };
    });
    html("[data-season-mix]", parts.length ? PlatformCharts.donut(parts, String(list.length), "races") : '<p class="pf-empty">No races this season.</p>');
  }

  function raceRow(r) {
    return '<li class="pf-racerow"><a class="pf-racerow__main" href="' + INTEL + esc(r.key) + '"><span class="pf-racerow__date">' + r.date.slice(5) +
      "</span><strong>" + esc(r.name) + "</strong><small>" + C.km(r.distance) + " · " + esc(r.duration || "-") + (r.rank ? " · #" + r.rank.place + " / " + fmt(r.rank.total) : "") +
      "</small></a>" + (r.url ? '<a class="pf-racerow__report" href="' + esc(r.url) + '" title="Race report" aria-label="Race report: ' + esc(r.title) + '"><i class="fa-regular fa-file-lines"></i></a>' : "") + "</li>";
  }

  function bestPerformances(list) {
    html("[data-best]", C.bestPerformances(list, 5).map(function (r) {
      var medal = r.rank.place <= 3 ? ["🥇", "🥈", "🥉"][r.rank.place - 1] : "";
      return '<li><a href="' + INTEL + esc(r.key) + '"><strong>' + esc(r.name) + " · " + C.km(r.distance) + "</strong><span>#" + r.rank.place + " of " + fmt(r.rank.total) +
        " · top " + C.topPercent(r) + "% · " + esc(r.location) + '</span></a><em class="pf-medal">' + medal + "</em></li>";
    }).join("") || '<li class="pf-empty">No ranked results.</li>');
  }

  function renderSeason() {
    var list = C.inYear(races, state.year);
    var prevYear = String(C.num(state.year) - 1);
    $("[data-season-title]").textContent = state.year;
    html("[data-season-kpis]", kpis(C.summarize(list), RACES + "?year=" + state.year, C.summarize(C.inYear(races, prevYear)), prevYear));
    pills();
    seasonChart(list);
    seasonMix(list);
    bestPerformances(list);
    html("[data-season-races]", list.map(raceRow).join("") || '<li class="pf-empty">No races this season.</li>');
  }

  function personalRecords() {
    var pr = C.personalRecords(races);
    var rows = [
      pr.half && ["Half marathon", C.clock(pr.half.secs), C.pace(pr.half.secs, pr.half.paceKm), pr.half],
      pr.marathon && ["Marathon", C.clock(pr.marathon.secs), C.pace(pr.marathon.secs, pr.marathon.paceKm), pr.marathon],
      pr.longest && ["Longest race", C.km(pr.longest.distance), pr.longest.duration, pr.longest],
      pr.climb && ["Most climbing", fmt(pr.climb.elevation) + " m", C.km(pr.climb.distance), pr.climb]
    ].filter(Boolean);
    html("[data-prs]", rows.map(function (row) {
      var r = row[3];
      return '<a class="pf-pr" href="' + INTEL + esc(r.key) + '"><span class="pf-pr__label">' + row[0] + '</span><code class="pf-pr__value">' + esc(row[1]) +
        '</code><span class="pf-pr__where">' + esc(r.name) + " " + r.year + "<small>" + esc(row[2]) + "</small></span></a>";
    }).join("") || '<p class="pf-empty">No records yet.</p>');
  }

  function allTime() {
    var years = C.yearlyVolume(races);
    html("[data-total-kpis]", kpis(C.summarize(races), RACES));
    $("[data-total-range]").textContent = years.length > 1 ? years[0].year + " - " + years[years.length - 1].year : (years[0] ? years[0].year : "");
    personalRecords();
    return years.map(function (y) { return { label: y.year, value: y.km, detail: y.count + " races", href: RACES + "?year=" + y.year }; });
  }

  function hybridTraining() {
    var today = new Date().toISOString().slice(0, 10);
    var month = C.rangeOf("month", C.shiftAnchor("month", today, -1));
    var url = "/training/?date=" + month.from;
    $("[data-hybrid-month]").href = url;
    $("[data-hybrid-month] span").textContent = new Intl.DateTimeFormat("en-GB", {
      month: "long", year: "numeric", timeZone: "UTC"
    }).format(new Date(month.from));
    var total = 0, count = 0;
    var groups = {
      running: { label: "Running", value: 0, count: 0 },
      strength: { label: "Strength", value: 0, count: 0 },
      conditioning: { label: "Conditioning", value: 0, count: 0 }
    };
    DATA.activities.forEach(function (a) {
      if (a.date < month.from || a.date > month.to) return;
      var group = groups[C.hybridCategory(a)];
      if (!group) return;
      group.value += a.moving;
      group.count++;
      total += a.moving;
      count++;
    });
    var parts = Object.values(groups).map(function (g) {
      var sport = g === groups.conditioning ? "HYROX training" : g.label;
      return { label: g.label, value: g.value, href: url + "&sport=" + encodeURIComponent(sport),
        sub: C.hoursMinutes(g.value) + " · " + g.count + (g.count === 1 ? " session" : " sessions") };
    });
    var duration = C.hoursMinutes(total).replace(" h", "h").replace(" min", "m");
    html("[data-sports]", PlatformCharts.donut(parts, duration, count + (count === 1 ? " session" : " sessions")));
  }

  var yearPoints = allTime();
  function renderCharts() {
    seasonChart(C.inYear(races, state.year));
    PlatformCharts.bars($("[data-year-chart]"), yearPoints, "km");
  }

  root.addEventListener("click", function (e) {
    var pill = e.target.closest("[data-year]");
    if (pill) { state.year = pill.getAttribute("data-year"); renderSeason(); }
  });

  renderSeason();
  PlatformCharts.bars($("[data-year-chart]"), yearPoints, "km");
  hybridTraining();
  PlatformCharts.onResize($("[data-year-chart]"), renderCharts);
})();
