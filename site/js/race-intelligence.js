// Race Intelligence: filterable race database with detail view, edition history and comparison.
(function () {
  "use strict";

  var root = document.querySelector("[data-race-intel]");
  var dataEl = document.getElementById("platform-data");
  if (!root || !dataEl) return;

  var C = PlatformCore, esc = PlatformCharts.esc, fmt = C.fmt, km = C.km;
  var races = C.prepareRaces(JSON.parse(dataEl.textContent).races);
  var filters = { search: "", type: "", country: "", year: "" };
  var selected = null, compareWith = null, comparing = false, map = null;
  var stacked = window.matchMedia("(max-width: 899px)");

  function $(selector) { return root.querySelector(selector); }
  function byUrl(url) { return races.filter(function (r) { return r.url === url; })[0]; }
  function placeText(r) { return r.rank ? "#" + r.rank.place + " / " + fmt(r.rank.total) : "-"; }
  function pacePerKm(r) { return r.secs / (r.paceKm || 1); }

  // Same marker logic as the race map: "road" only labels races with no more specific type.
  function primaryType(r) {
    var specific = r.types.filter(function (t) { return t !== "road"; });
    return specific[0] || "road";
  }
  function badge(r) {
    var type = primaryType(r);
    return '<span class="pf-tag pf-tag--' + type + '">' + esc(RaceTypes.LABELS[type]) + "</span>";
  }

  function fillSelect(key, values, label) {
    var el = $('[data-f="' + key + '"]');
    values.forEach(function (v) {
      var o = document.createElement("option");
      o.value = v;
      o.textContent = label ? label(v) : v;
      el.appendChild(o);
    });
  }
  function uniq(values) { return Array.from(new Set(values)).filter(Boolean); }

  fillSelect("type", Object.keys(RaceTypes.LABELS).filter(function (t) { return races.some(function (r) { return r.types.indexOf(t) > -1; }); }),
    function (t) { return RaceTypes.LABELS[t]; });
  fillSelect("country", uniq(races.map(function (r) { return r.country; })).sort());
  fillSelect("year", C.years(races));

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
    $("[data-summary]").textContent = list.length + " races · " + fmt(C.summarize(list).km) + " km";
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
      '<div class="pf-detail-grid"><div class="pf-panel"><h3>Location</h3><div class="pf-map" data-map></div></div>' +
      '<div class="pf-panel"><h3>' + (eds.length > 1 ? "Editions" : "Edition") + '</h3><div data-editions></div></div></div>';
    if (r.photos.length) {
      html += '<div class="pf-panel"><h3>Photos</h3><div class="pf-photos">' + r.photos.map(function (src) {
        return '<img class="spotlight" src="' + esc(src) + '" data-src="' + esc(src) + '" alt="Photo from ' + esc(r.title) + '" loading="lazy">';
      }).join("") + "</div></div>";
    }
    html += '<div class="pf-actions">' + links(r) + '<button type="button" class="pf-btn pf-btn--primary" data-compare-toggle><i class="fa-solid fa-scale-balanced"></i> ' +
      (comparing ? "Close comparison" : "Compare") + "</button></div>";
    if (comparing) html += compareHtml(r);
    host.innerHTML = html;
    renderEditions(r, eds);
    renderMap(r);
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

  function renderMap(r) {
    var el = $("[data-map]");
    if (!el) return;
    if (r.lat === "" || r.lng === "") { el.innerHTML = '<p class="pf-empty">No location data.</p>'; return; }
    if (!window.L) { el.innerHTML = '<p class="pf-empty">Map unavailable.</p>'; return; }
    if (map) map.remove();
    var point = [C.num(r.lat), C.num(r.lng)];
    map = L.map(el, { scrollWheelZoom: false }).setView(point, 9);
    L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
      attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors', maxZoom: 18
    }).addTo(map);
    var route = C.decodePolyline(r.route || "");
    if (route.length > 1) {
      var line = L.polyline(route, { color: "#10b981", weight: 4, opacity: 0.9 }).addTo(map);
      L.circleMarker(route[0], { radius: 5, color: "#fff", weight: 2, fillColor: "#10b981", fillOpacity: 1 }).addTo(map);
      map.fitBounds(line.getBounds(), { padding: [20, 20] });
    } else {
      L.circleMarker(point, { radius: 9, color: "#10b981", weight: 3, fillColor: "#10b981", fillOpacity: 0.35 }).addTo(map);
    }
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

  function select(r, userInitiated) {
    selected = r;
    renderList();
    renderDetail();
    if (r && userInitiated) history.replaceState(null, "", "#" + encodeURIComponent(r.slug));
    if (userInitiated && stacked.matches) $("[data-detail]").scrollIntoView({ behavior: "smooth", block: "start" });
  }

  root.addEventListener("input", function (e) {
    var key = e.target.getAttribute && e.target.getAttribute("data-f");
    if (key) { filters[key] = e.target.value; renderList(); }
  });
  root.addEventListener("change", function (e) {
    if (e.target.hasAttribute("data-compare-select")) { compareWith = byUrl(e.target.value); renderDetail(); }
  });
  root.addEventListener("click", function (e) {
    var item = e.target.closest("[data-url]");
    if (item) {
      var r = byUrl(item.getAttribute("data-url"));
      if (comparing && selected && r !== selected && item.classList.contains("pf-item")) { compareWith = r; renderList(); renderDetail(); return; }
      select(r, true);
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

  var filterBox = $("[data-filterbox]");
  if (filterBox && !stacked.matches) filterBox.open = true;

  var slug = decodeURIComponent(location.hash.slice(1));
  var fromHash = races.filter(function (r) { return r.slug === slug; })[0];
  renderList();
  select(fromHash || filtered()[0] || null, false);
  window.addEventListener("load", function () { if (selected) renderMap(selected); });
})();
