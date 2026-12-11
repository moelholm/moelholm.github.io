// Races: filterable race database with overview map, stats, detail view, edition history and comparison.
(function () {
  "use strict";

  var root = document.querySelector("[data-races]");
  var dataEl = document.getElementById("platform-data");
  if (!root || !dataEl) return;

  var C = PlatformCore, esc = PlatformCharts.esc, fmt = C.fmt, km = C.km;
  var races = C.prepareRaces(JSON.parse(dataEl.textContent).races);
  var filters = { search: "", type: "", country: "", year: "" };
  var selected = null, compareWith = null, comparing = false;
  var map = null, markerLayer = null, routeLayer = null;
  var TYPE_COLORS = { trail: "#22c55e", ultra: "#f43f5e", halfmarathon: "#22b8cf", marathon: "#8b5cf6", backyard: "#f59e0b", road: "#94a3b8" };
  var stacked = window.matchMedia("(max-width: 899px)");

  function $(selector) { return root.querySelector(selector); }
  function byUrl(url) { return races.filter(function (r) { return r.url === url; })[0]; }
  function placeText(r) { return r.rank ? "#" + r.rank.place + " / " + fmt(r.rank.total) : "-"; }
  function pacePerKm(r) { return r.secs / (r.paceKm || 1); }

  // "road" only labels races with no more specific type.
  function primaryType(r) {
    var specific = r.types.filter(function (t) { return t !== "road"; });
    return specific[0] || "road";
  }
  function badge(r) {
    var type = primaryType(r);
    return '<span class="pf-tag pf-tag--' + type + '">' + esc(RaceTypes.LABELS[type]) + "</span>";
  }

  function uniq(values) { return Array.from(new Set(values)).filter(Boolean); }

  function chips(selector, key, values, label) {
    $(selector).innerHTML = [""].concat(values).map(function (v) {
      return '<button type="button" class="pf-pill' + (filters[key] === v ? " is-active" : "") + '" data-chip="' + key + '" data-value="' + esc(v) + '" aria-pressed="' + (filters[key] === v) + '">' +
        (key === "type" && v ? '<i class="pf-dot" style="background:' + TYPE_COLORS[v] + '"></i>' : "") + esc(v ? (label ? label(v) : v) : "All") + "</button>";
    }).join("");
  }
  function renderChips() {
    chips("[data-years]", "year", C.years(races));
    chips("[data-types]", "type", Object.keys(RaceTypes.LABELS).filter(function (t) { return races.some(function (r) { return r.types.indexOf(t) > -1; }); }),
      function (t) { return RaceTypes.LABELS[t]; });
  }
  uniq(races.map(function (r) { return r.country; })).sort().forEach(function (c) {
    var o = document.createElement("option");
    o.value = o.textContent = c;
    $('[data-f="country"]').appendChild(o);
  });

  function filtered() {
    var q = filters.search.toLowerCase();
    return races.filter(function (r) {
      return (!q || (r.title + " " + r.location).toLowerCase().indexOf(q) > -1) &&
        (!filters.type || r.types.indexOf(filters.type) > -1) &&
        (!filters.country || r.country === filters.country) &&
        (!filters.year || r.year === filters.year);
    });
  }

  function renderList() {
    var list = filtered();
    $("[data-summary]").textContent = list.length + (list.length === 1 ? " race" : " races");
    $("[data-list]").innerHTML = list.map(function (r) {
      var thumb = r.cover ? '<img src="' + esc(r.cover) + '" alt="" loading="lazy">' : '<span class="pf-thumb__ph"><i class="fa-solid fa-person-running"></i></span>';
      return '<li><button type="button" class="pf-item' + (selected === r ? " is-active" : "") + (comparing && compareWith === r ? " is-compare" : "") + '" data-url="' + esc(r.url) +
        '"><span class="pf-thumb">' + thumb + '</span><span class="pf-item__body"><strong>' + esc(r.title) + "</strong><small>" + km(r.distance) + " · " +
        esc(r.duration || "-") + (r.rank ? " · #" + r.rank.place : "") + "</small></span>" + badge(r) + "</button></li>";
    }).join("") || '<li class="pf-empty">No races match these filters.</li>';
  }

  function stat(label, value, sub) {
    return '<div class="pf-stat"><span>' + label + "</span><strong>" + value + "</strong>" + (sub ? "<small>" + sub + "</small>" : "") + "</div>";
  }

  function renderStats(list) {
    var s = C.summarize(list);
    $("[data-stats]").innerHTML = stat("Races", fmt(s.count)) + stat("Distance", fmt(s.km) + " km") + stat("Time", fmt(Math.round(s.secs / 3600)) + " h") +
      stat("Climbing", fmt(s.elevation) + " m") + stat("Ultras", fmt(s.ultra), "marathons " + s.marathon + " · halves " + s.half) +
      stat("Longest", s.longest ? km(s.longest.distance) : "-", s.longest ? esc(s.longest.name) : "");
  }

  function links(r) {
    var out = '<a class="pf-btn" href="' + esc(r.url) + '"><i class="fa-regular fa-file-lines"></i> Race report</a>';
    [[r.results, "fa-solid fa-list-ol", "Official results"], [r.strava, "fa-brands fa-strava", "Strava"], [r.website, "fa-solid fa-globe", "Website"]].forEach(function (l) {
      if (l[0]) out += '<a class="pf-btn" href="' + esc(l[0]) + '" target="_blank" rel="noopener"><i class="' + l[1] + '"></i> ' + l[2] + "</a>";
    });
    return out;
  }

  function longDate(iso) {
    return new Date(iso + "T12:00:00").toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", year: "numeric" });
  }

  function renderDetail() {
    var host = $("[data-detail]"), r = selected;
    if (!r) { host.innerHTML = '<p class="pf-empty">Select a race to see the details.</p>'; return; }
    var eds = C.editionsOf(races, r);
    var cover = r.cover ? ' style="background-image:linear-gradient(90deg,rgba(10,16,23,.95) 25%,rgba(10,16,23,.35)),url(\'' + esc(r.cover) + '\')"' : "";
    var html = '<article class="pf-hero-card"' + cover + "><h2>" + esc(r.title) + '</h2><p class="pf-meta"><i class="fa-regular fa-calendar"></i> ' + longDate(r.date) +
      (r.location ? ' · <i class="fa-solid fa-location-dot"></i> ' + esc(r.location) + (r.country ? ", " + esc(r.country) : "") : "") + '</p><div class="pf-tags">' +
      r.types.map(function (t) { return '<span class="pf-tag pf-tag--' + t + '">' + esc(RaceTypes.LABELS[t]) + "</span>"; }).join("") + "</div></article>" +
      '<div class="pf-stats">' + stat("Time", esc(r.secs ? C.clock(r.secs) : "-")) + stat("Position", esc(placeText(r)), r.rank ? "top " + C.topPercent(r) + "%" : "") +
      stat("Avg pace", esc(C.pace(r.secs, r.paceKm)), km(r.distance)) + stat("Climbing", r.elevation ? fmt(r.elevation) + " m" : "-", r.elevation ? fmt(r.elevation / r.distance, 1) + " m/km" : "") + "</div>" +
      '<div class="pf-detail-grid"><div class="pf-panel"><h3>Elevation profile</h3>' + profileHtml(r) + '</div>' +
      '<div class="pf-panel"><h3>' + (eds.length > 1 ? "Editions" : "Edition") + '</h3><div data-editions></div></div></div>';
    if (r.photos.length) {
      html += '<div class="pf-panel"><h3>Photos</h3><div class="pf-photos">' + r.photos.map(function (src) {
        return '<img class="spotlight" src="' + esc(src) + '" data-src="' + esc(src) + '" alt="Photo from ' + esc(r.title) + '" loading="lazy">';
      }).join("") + "</div></div>";
    }
    html += '<div class="pf-actions">' + links(r) + '<button type="button" class="pf-btn" data-show-map><i class="fa-solid fa-map-location-dot"></i> Show on map</button><button type="button" class="pf-btn pf-btn--primary" data-compare-toggle><i class="fa-solid fa-scale-balanced"></i> ' +
      (comparing ? "Close comparison" : "Compare") + "</button></div>";
    if (comparing) html += compareHtml(r);
    host.innerHTML = html;
    renderEditions(r, eds);
  }

  function profileHtml(r) {
    return Array.isArray(r.altitude) && r.altitude.length > 2 ? PlatformCharts.profile(r.altitude) :
      '<p class="pf-note">No elevation profile for this race yet.</p>';
  }

  function renderEditions(r, eds) {
    var el = $("[data-editions]");
    if (eds.length < 2) {
      el.innerHTML = '<p class="pf-note">First edition I have run - no earlier or later edition to compare with yet.</p>';
      return;
    }
    var slowest = Math.max.apply(null, eds.map(pacePerKm));
    el.innerHTML = '<ul class="pf-eds">' + eds.map(function (e) {
      return '<li class="' + (e === r ? "is-current" : "") + '"><button type="button" data-url="' + esc(e.url) + '"><b>' + e.year + '</b><span class="pf-eds__bar"><i style="width:' +
        Math.round(pacePerKm(e) / slowest * 100) + '%"></i></span><small>' + km(e.distance) + " · " + esc(e.duration) + (e.rank ? " · " + placeText(e) : "") + "</small></button></li>";
    }).join("") + '</ul><p class="pf-note">Bars show average pace - shorter is faster.</p><button type="button" class="pf-btn" data-compare-edition><i class="fa-solid fa-scale-balanced"></i> Compare editions</button>';
  }

  function hasLocation(r) { return r.lat !== "" && r.lng !== ""; }

  function initMap() {
    var el = $("[data-map]");
    if (!window.L) { el.innerHTML = '<p class="pf-empty">Map unavailable.</p>'; return; }
    map = L.map(el, { scrollWheelZoom: false }).setView([50, 10], 4);
    L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
      attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors', maxZoom: 18
    }).addTo(map);
    markerLayer = L.layerGroup().addTo(map);
    routeLayer = L.layerGroup().addTo(map);
  }

  // One dot per filtered race; the selected race also gets its Strava route drawn and zoomed to.
  function renderMap(list, focus) {
    if (!map) return;
    markerLayer.clearLayers();
    routeLayer.clearLayers();
    var points = [];
    list.filter(hasLocation).forEach(function (r) {
      var point = [C.num(r.lat), C.num(r.lng)], active = r === selected;
      points.push(point);
      L.circleMarker(point, { radius: active ? 10 : 7, color: active ? "#fff" : "#0b141b", weight: active ? 3 : 1.5, fillColor: TYPE_COLORS[primaryType(r)], fillOpacity: 0.95 })
        .bindTooltip(esc(r.title) + " · " + r.year).on("click", function () { select(r, true, false); }).addTo(markerLayer);
    });
    var route = selected ? C.decodePolyline(selected.route || "") : [];
    if (route.length > 1) {
      var line = L.polyline(route, { color: "#10b981", weight: 4, opacity: 0.95 }).addTo(routeLayer);
      if (focus) map.fitBounds(line.getBounds(), { padding: [24, 24] });
    } else if (focus && selected && hasLocation(selected)) {
      map.setView([C.num(selected.lat), C.num(selected.lng)], 10);
    }
    if (!focus && points.length) map.fitBounds(L.latLngBounds(points), { padding: [30, 30], maxZoom: 9 });
  }

  function compareHtml(a) {
    var others = races.filter(function (x) { return x !== a; });
    if (!compareWith || compareWith === a) compareWith = C.editionsOf(races, a).filter(function (x) { return x !== a; })[0] || others[0];
    var b = compareWith;
    if (!b) return "";
    var options = others.map(function (x) { return '<option value="' + esc(x.url) + '"' + (x === b ? " selected" : "") + ">" + esc(x.title) + "</option>"; }).join("");
    function better(x, y, lowerWins) { return !x || !y || x === y ? "" : (x < y) === lowerWins ? "pf-win-a" : "pf-win-b"; }
    function row(label, va, vb, winner) { return '<tr class="' + (winner || "") + '"><th>' + label + "</th><td>" + va + "</td><td>" + vb + "</td></tr>"; }
    var sameDistance = a.paceKm === b.paceKm;
    var topA = a.rank ? a.rank.place / a.rank.total : 0, topB = b.rank ? b.rank.place / b.rank.total : 0;
    return '<div class="pf-panel pf-compare"><h3>Compare races</h3><label class="pf-field">Compare with <select data-compare-select>' + options + "</select></label>" +
      '<div class="pf-tablewrap"><table><thead><tr><th></th><th>' + esc(a.title) + "</th><th>" + esc(b.title) + "</th></tr></thead><tbody>" +
      row("Date", a.date, b.date) + row("Distance", km(a.distance), km(b.distance), better(a.distance, b.distance, false)) +
      row("Time", esc(a.duration), esc(b.duration), better(a.secs, b.secs, true)) +
      row("Avg pace", C.pace(a.secs, a.paceKm), C.pace(b.secs, b.paceKm), sameDistance ? better(pacePerKm(a), pacePerKm(b), true) : "") +
      row("Position", placeText(a), placeText(b), better(topA, topB, true)) +
      row("Climbing", a.elevation ? fmt(a.elevation) + " m" : "-", b.elevation ? fmt(b.elevation) + " m" : "-") + "</tbody></table></div></div>";
  }

  function refresh(focus) {
    var list = filtered();
    renderChips();
    renderList();
    renderStats(list);
    renderMap(list, focus);
  }

  function select(r, userInitiated, scroll) {
    selected = r;
    refresh(userInitiated);
    renderDetail();
    if (r && userInitiated) history.replaceState(null, "", "#" + encodeURIComponent(r.key));
    if (scroll && stacked.matches) $("[data-detail]").scrollIntoView({ behavior: "smooth", block: "start" });
  }

  root.addEventListener("input", function (e) {
    var key = e.target.getAttribute && e.target.getAttribute("data-f");
    if (key) { filters[key] = e.target.value; refresh(false); }
  });
  root.addEventListener("change", function (e) {
    if (e.target.hasAttribute("data-compare-select")) { compareWith = byUrl(e.target.value); renderDetail(); }
  });
  root.addEventListener("click", function (e) {
    var chip = e.target.closest("[data-chip]");
    if (chip) { filters[chip.getAttribute("data-chip")] = chip.getAttribute("data-value"); refresh(false); return; }
    if (e.target.closest("[data-show-map]")) { $("[data-map]").scrollIntoView({ behavior: "smooth", block: "center" }); return; }
    var item = e.target.closest("[data-url]");
    if (item) {
      var r = byUrl(item.getAttribute("data-url"));
      if (comparing && selected && r !== selected && item.classList.contains("pf-item")) { compareWith = r; renderList(); renderDetail(); return; }
      select(r, true, true);
      return;
    }
    if (e.target.closest("[data-compare-toggle]")) { comparing = !comparing; renderList(); renderDetail(); return; }
    if (e.target.closest("[data-compare-edition]")) {
      var eds = C.editionsOf(races, selected), i = eds.indexOf(selected);
      compareWith = eds[i + 1] || eds[i - 1];
      comparing = true;
      renderList();
      renderDetail();
    }
  });

  var hash = decodeURIComponent(location.hash.slice(1));
  var fromHash = races.filter(function (r) { return r.key === hash || r.slug === hash; })[0];
  initMap();
  selected = fromHash || filtered()[0] || null;
  refresh(Boolean(fromHash));
  renderDetail();
})();
