// Races page: filterable race database with an overview map, stats, race details, editions and comparison.
(function () {
  "use strict";

  var root = document.querySelector("[data-races]");
  var dataEl = document.getElementById("platform-data");
  if (!root || !dataEl) return;

  var C = PlatformCore, esc = PlatformCharts.esc, stat = PlatformCharts.stat, fmt = C.fmt, km = C.km;
  var races = C.prepareRaces(JSON.parse(dataEl.textContent).races);
  var query = new URLSearchParams(location.search);
  var filters = { search: "", type: query.get("type") || "", country: query.get("country") || "", year: query.get("year") || "" };
  var selected = null, compareWith = null, comparing = false;
  var hasMaps = Boolean(window.L && L.markerClusterGroup);
  var overview = null, routeMap = null;
  var storyMonths = new Map();
  var thumbnails = window.IntersectionObserver && new IntersectionObserver(function (entries) {
    entries.forEach(function (entry) {
      if (!entry.isIntersecting) return;
      entry.target.src = entry.target.dataset.thumb;
      thumbnails.unobserve(entry.target);
    });
  });

  function $(selector) { return root.querySelector(selector); }
  function byKey(key) { return races.filter(function (r) { return r.key === key; })[0]; }
  function placeText(r) { return r.rank ? "#" + r.rank.place + " / " + fmt(r.rank.total) : "N/A"; }
  function pacePerKm(r) { return r.secs / (r.paceKm || 1); }
  function raceTime(r) { return r.secs ? C.clock(r.secs) : "-"; }
  function recordedTime(r) {
    var secs = r.official && r.recorded ? C.seconds(r.recorded.duration) : 0;
    return secs && secs !== r.secs ? "Recorded " + C.clock(secs) : "";
  }
  function tag(type) { return '<span class="pf-tag pf-tag--' + type + '">' + esc(RaceTypes.LABELS[type]) + "</span>"; }
  function longDate(iso) {
    return new Date(iso + "T12:00:00").toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", year: "numeric" });
  }

  // Filters ---------------------------------------------------------------------------------------

  var typesInUse = Object.keys(RaceTypes.LABELS).filter(function (t) { return races.some(function (r) { return r.types.indexOf(t) > -1; }); });

  function chips(selector, key, values, label) {
    $(selector).innerHTML = [""].concat(values).map(function (v) {
      var on = filters[key] === v;
      return '<button type="button" class="pf-pill' + (on ? " is-active" : "") + '" data-chip="' + key + '" data-value="' + esc(v) + '" aria-pressed="' + on + '">' +
        (key === "type" && v ? '<i class="pf-swatch pf-swatch--' + v + '"></i>' : "") + esc(v ? label(v) : "All") + "</button>";
    }).join("");
  }

  function renderChips() {
    chips("[data-years]", "year", C.years(races), String);
    chips("[data-types]", "type", typesInUse, function (t) { return RaceTypes.LABELS[t]; });
  }

  Array.from(new Set(races.map(function (r) { return r.country; }))).filter(Boolean).sort().forEach(function (c) {
    var o = document.createElement("option");
    o.value = o.textContent = c;
    $('[data-f="country"]').appendChild(o);
  });

  function filtered() {
    var q = filters.search.trim().toLowerCase();
    return races.filter(function (r) {
      return (!q || (r.title + " " + r.location).toLowerCase().indexOf(q) > -1) &&
        (!filters.type || r.types.indexOf(filters.type) > -1) &&
        (!filters.country || r.country === filters.country) &&
        (!filters.year || r.year === filters.year);
    });
  }

  // Overview: stats, map and list for the filtered races ----------------------------------------

  function renderStats(list) {
    var s = C.summarize(list);
    $("[data-stats]").innerHTML = stat("Races", fmt(s.count)) + stat("Distance", fmt(s.km) + " km") + stat("Time", C.hoursMinutes(s.secs)) +
      stat("Climbing", fmt(s.elevation) + " m") + stat("Ultras", fmt(s.ultra), s.marathon + " marathons · " + s.half + " halves") +
      stat("Longest", s.longest ? km(s.longest.distance) : "-", s.longest ? esc(s.longest.name) : "");
  }

  function renderList(list) {
    if (thumbnails) thumbnails.disconnect();
    $("[data-summary]").textContent = list.length + (list.length === 1 ? " race" : " races");
    $("[data-list]").innerHTML = list.map(function (r) {
      var thumb = r.cover ? '<img ' + (thumbnails ? 'data-thumb' : 'src') + '="' + esc(r.cover) + '" alt="" loading="lazy" decoding="async">' : '<span class="pf-thumb__ph"><i class="fa-solid fa-person-running"></i></span>';
      return '<li><button type="button" class="pf-item' + (selected === r ? " is-active" : "") + (comparing && compareWith === r ? " is-compare" : "") +
        '" data-key="' + esc(r.key) + '"><span class="pf-thumb">' + thumb + '</span><span class="pf-item__body"><strong>' + esc(r.title) + "</strong><small>" +
        km(r.distance) + " · " + raceTime(r) + (r.rank ? " · #" + r.rank.place : "") + "</small></span>" + tag(RaceTypes.primary(r.types)) + "</button></li>";
    }).join("") || '<li class="pf-empty">No races match these filters.</li>';
    if (thumbnails) $("[data-list]").querySelectorAll("[data-thumb]").forEach(function (img) { thumbnails.observe(img); });
  }

  function popup(r) {
    return "<strong>" + esc(r.title) + "</strong><br>" + longDate(r.date) + " · " + km(r.distance) +
      '<br><button type="button" class="pf-btn pf-btn--sm" data-details>Race details <i class="fa-solid fa-arrow-down"></i></button>';
  }

  function refresh() {
    var list = filtered();
    renderChips();
    renderStats(list);
    renderList(list);
    if (overview) overview.show(list);
  }

  // Selected race -----------------------------------------------------------------------------------

  function links(r) {
    var out = "";
    [[r.results, "fa-solid fa-list-ol", "Official results"], [C.garminUrl(r.activityUrl), "fa-solid fa-up-right-from-square", "Garmin Connect"], [r.website, "fa-solid fa-globe", "Website"]].forEach(function (l) {
      if (l[0]) out += '<a class="pf-btn" href="' + esc(l[0]) + '" target="_blank" rel="noopener"><i class="' + l[1] + '"></i> ' + l[2] + "</a>";
    });
    return out;
  }

  function noteText(text) {
    // Some older notes deliberately space out result links.
    text = text.replace(/https?\s*:\s*\/\/\s*www\s*\.\s*sportstiming\s*\.\s*dk(?=\/event\/)/gi, "https://www.sportstiming.dk")
      .replace(/(^|\s)live\s*\.\s*utmb\s*\.\s*world(?=\/)/gi, "$1https://live.utmb.world")
      .replace(/^\*\s*\n(?=https:\/\/www\.sportstiming\.dk\/event\/)/gm, "Results: ");
    return text.split(/(https?:\/\/[^\s<>"']+)/i).map(function (part, i) {
      if (i % 2 === 0) return esc(part);
      return '<a target="_blank" rel="noopener" href="' + esc(part) + '">' + esc(part.split("/")[2]) + "</a>";
    }).join("");
  }

  function story(r, notes) {
    var parsed = RaceStory.parse(r.url ? "" : notes);
    var time = parsed.time, position = parsed.position, tagged = r.tagged || [];
    // Race tags in the Garmin notes win over values written in the notes text.
    if (tagged.indexOf("duration") >= 0) time = null;
    if (tagged.indexOf("position") >= 0) position = null;
    var html = '<div class="pf-stats">' +
      stat(time ? time.label : tagged.indexOf("duration") >= 0 ? "Official time" : r.url ? "Time" : "Elapsed time", time ? esc(time.value) : raceTime(r),
        time && r.secs ? "Recorded " + raceTime(r) : recordedTime(r)) +
      stat("Position", position ? placeText({ rank: position }) : placeText(r),
        position ? esc(position.label || "From activity notes") : r.rank ? "top " + C.topPercent(r) + "%" : "") +
      stat("Elapsed pace", esc(C.pace(r.secs, r.paceKm)), km(r.distance)) +
      stat("Climbing", r.elevation ? fmt(r.elevation) + " m" : "-", r.elevation ? fmt(r.elevation / r.distance, 1) + " m/km" : "") + "</div>";
    if (r.url) {
      html += '<div class="pf-panel pf-story"><div class="pf-panel__head"><h3>Race notes</h3>' +
        '<a class="pf-btn pf-btn--sm" href="' + esc(r.url) + '">Race report <i class="fa-solid fa-arrow-right"></i></a></div>' +
        (r.intro ? "<p>" + esc(r.intro) + "</p>" : "") + "</div>";
    } else if (parsed.notes) {
      html += '<div class="pf-panel pf-story"><div class="pf-panel__head"><h3>Race notes ⚡</h3>' +
        '<span class="pf-chip">Activity notes</span></div><p>' + noteText(parsed.notes) + "</p></div>";
    }
    return html;
  }

  function gallery(r) {
    return '<div class="pf-panel__head"><h3>Impressions 📸</h3><span class="pf-chip">' +
      r.photos.length + (r.photos.length === 1 ? " photo" : " photos") + '</span></div><div class="pf-photos">' + r.photos.map(function (p, i) {
        return '<img class="spotlight" src="' + esc(p.thumb) + '" data-src="' + esc(p.url) + '" alt="' + esc(r.title) + ' · Photo ' + (i + 1) + '" loading="lazy">';
      }).join("") + "</div>";
  }

  function loadStory(r, target, photos) {
    var month = r.archiveMonth;
    if (!storyMonths.has(month)) {
      storyMonths.set(month, fetch("/training/history/" + month + ".json").then(function (response) {
        if (!response.ok) throw new Error("Race notes unavailable");
        return response.json();
      }).catch(function (error) {
        storyMonths.delete(month);
        throw error;
      }));
    }
    storyMonths.get(month).then(function (rows) {
      if (!target.isConnected) return;
      var activity = rows.find(function (a) { return a.public === true && String(a.id) === r.id; });
      if (!activity) throw new Error("Race missing from archive");
      r.notes = activity.description;
      if (photos && activity.photos && activity.photos.length) {
        r.photos = activity.photos;
        photos.innerHTML = gallery(r);
      }
      r.archiveMonth = null;
      target.innerHTML = story(r, r.notes);
    }).catch(function () {
      if (target.isConnected) target.insertAdjacentHTML("beforeend", '<p class="pf-note">Race notes unavailable.</p>');
    });
  }

  function routePanel(r) {
    var profile = r.altitude.length > 2 ? PlatformCharts.profile(r.altitude) : '<p class="pf-note">No elevation profile for this race yet.</p>';
    var hasRoute = r.trackUrl || r.route;
    var map = hasMaps && (hasRoute || RaceMaps.located(r)) ? '<div class="pf-map pf-map--route" data-route-map aria-label="Route map"></div>' : '<p class="pf-note">Route map unavailable.</p>';
    return '<div class="pf-panel" data-route-panel><h3>' + (hasRoute ? "Route" : "Location") + "</h3>" + map + "<h3>Elevation</h3><div data-route-profile>" + profile + "</div></div>";
  }

  function editionsPanel(r) {
    var eds = C.editionsOf(races, r);
    if (eds.length < 2) {
      return '<div class="pf-panel"><h3>Edition</h3><p class="pf-note">First edition I have run - no other edition to compare with yet.</p></div>';
    }
    var slowest = Math.max.apply(null, eds.map(pacePerKm));
    return '<div class="pf-panel"><h3>Editions</h3><ul class="pf-eds">' + eds.map(function (e) {
      return '<li class="' + (e === r ? "is-current" : "") + '"><button type="button" data-key="' + esc(e.key) + '"><b>' + e.year + '</b><span class="pf-eds__bar"><i style="width:' +
        Math.round(pacePerKm(e) / slowest * 100) + '%"></i></span><small>' + km(e.distance) + " · " + raceTime(e) + (e.rank ? " · " + placeText(e) : "") + "</small></button></li>";
    }).join("") + '</ul><p class="pf-note">Bars show average pace - shorter is faster.</p>' +
      '<button type="button" class="pf-btn" data-compare-edition><i class="fa-solid fa-scale-balanced"></i> Compare editions</button></div>';
  }

  function comparePanel(a) {
    var others = races.filter(function (x) { return x !== a; });
    if (!compareWith || compareWith === a) compareWith = C.editionsOf(races, a).filter(function (x) { return x !== a; })[0] || others[0];
    var b = compareWith;
    if (!b) return "";
    var options = others.map(function (x) { return '<option value="' + esc(x.key) + '"' + (x === b ? " selected" : "") + ">" + esc(x.title) + "</option>"; }).join("");
    function better(x, y, lowerWins) { return !x || !y || x === y ? "" : (x < y) === lowerWins ? "pf-win-a" : "pf-win-b"; }
    function row(label, va, vb, winner) { return '<tr class="' + (winner || "") + '"><th>' + label + "</th><td>" + va + "</td><td>" + vb + "</td></tr>"; }
    var topA = a.rank ? a.rank.place / a.rank.total : 0, topB = b.rank ? b.rank.place / b.rank.total : 0;
    var backyardA = a.types.includes("backyard"), backyardB = b.types.includes("backyard");
    // Editions share a course even when their recorded GPS distances differ slightly.
    var sameCourse = (a.series && a.series === b.series) || (a.paceKm > 0 && a.paceKm === b.paceKm);
    var timeWinner = backyardA && backyardB ? better(a.secs, b.secs, false) :
      !backyardA && !backyardB && sameCourse ? better(a.secs, b.secs, true) : "";
    return '<div class="pf-panel pf-compare" data-compare><h3>Compare races</h3><label class="pf-field">Compare with <select data-compare-select>' + options + "</select></label>" +
      '<div class="pf-tablewrap"><table><thead><tr><th></th><th>' + esc(a.title) + "</th><th>" + esc(b.title) + "</th></tr></thead><tbody>" +
      row("Date", a.date, b.date) + row("Distance", km(a.distance), km(b.distance), better(a.distance, b.distance, false)) +
      row(backyardA && backyardB ? "Time on course" : "Time", raceTime(a), raceTime(b), timeWinner) +
      row("Avg pace", C.pace(a.secs, a.paceKm), C.pace(b.secs, b.paceKm), sameCourse ? better(pacePerKm(a), pacePerKm(b), true) : "") +
      row("Position", placeText(a), placeText(b), better(topA, topB, true)) +
      row("Climbing", a.elevation ? fmt(a.elevation) + " m" : "-", b.elevation ? fmt(b.elevation) + " m" : "-") + "</tbody></table></div></div>";
  }

  function renderDetail() {
    var host = $("[data-detail]"), r = selected;
    if (routeMap) { routeMap.remove(); routeMap = null; }
    if (!r) { host.innerHTML = '<p class="pf-empty">Select a race to see the details.</p>'; return; }
    var cover = r.cover ? ' style="background-image:linear-gradient(90deg,rgba(10,16,23,.95) 25%,rgba(10,16,23,.35)),url(\'' + esc(r.cover) + '\')"' : "";
    var html = '<article class="pf-hero-card"' + cover + "><h2>" + esc(r.title) + '</h2><p class="pf-meta"><i class="fa-regular fa-calendar"></i> ' + longDate(r.date) +
      (r.location ? ' · <i class="fa-solid fa-location-dot"></i> ' + esc(r.location) + (r.country ? ", " + esc(r.country) : "") : "") + '</p><div class="pf-tags">' +
      r.types.map(tag).join("") + "</div></article>" +
      '<div data-story>' + story(r, r.notes) + "</div>";
    html += '<div class="pf-actions">' + links(r) + '<button type="button" class="pf-btn pf-btn--primary" data-compare-toggle><i class="fa-solid fa-scale-balanced"></i> ' +
      (comparing ? "Close comparison" : "Compare") + "</button></div>";
    if (comparing) html += comparePanel(r);
    if (r.photos.length) html += '<div class="pf-panel" data-gallery>' + gallery(r) + "</div>";
    host.innerHTML = html + '<div class="pf-detail-grid">' + routePanel(r) + editionsPanel(r) + "</div>";
    if (!r.url && r.archiveMonth) loadStory(r, $("[data-story]"), $("[data-gallery]"));
    var routeEl = $("[data-route-map]");
    if (routeEl) routeMap = RaceMaps.route(routeEl, r);
    if (r.trackUrl || r.route) RaceTrack.mount($("[data-route-panel]"), routeMap, r);
  }

  function scrollToDetail() { $("[data-detail]").scrollIntoView({ behavior: "smooth", block: "start" }); }

  function select(r) {
    selected = r;
    renderList(filtered());
    renderDetail();
    if (overview) overview.highlight(r);
    history.replaceState(null, "", "#" + encodeURIComponent(r.key));
  }

  // Events ------------------------------------------------------------------------------------------

  root.addEventListener("input", function (e) {
    var key = e.target.getAttribute("data-f");
    if (key) { filters[key] = e.target.value; refresh(); }
  });
  root.addEventListener("change", function (e) {
    if (e.target.hasAttribute("data-compare-select")) { compareWith = byKey(e.target.value); renderDetail(); }
  });
  root.addEventListener("click", function (e) {
    var chip = e.target.closest("[data-chip]");
    if (chip) { filters[chip.getAttribute("data-chip")] = chip.getAttribute("data-value"); refresh(); return; }
    if (e.target.closest("[data-details]")) { scrollToDetail(); return; }
    var item = e.target.closest("[data-key]");
    if (item) {
      var r = byKey(item.getAttribute("data-key"));
      if (comparing && r !== selected && item.classList.contains("pf-item")) { compareWith = r; renderList(filtered()); renderDetail(); return; }
      select(r);
      scrollToDetail();
      return;
    }
    if (e.target.closest("[data-compare-toggle]")) { comparing = !comparing; renderList(filtered()); renderDetail(); return; }
    if (e.target.closest("[data-compare-edition]")) {
      var eds = C.editionsOf(races, selected), i = eds.indexOf(selected);
      compareWith = eds[i + 1] || eds[i - 1];
      comparing = true;
      renderList(filtered());
      renderDetail();
      $("[data-compare]").scrollIntoView({ behavior: "smooth", block: "start" });
    }
  });

  // Start -------------------------------------------------------------------------------------------

  var mapEl = $("[data-overview-map]");
  if (hasMaps) overview = RaceMaps.overview(mapEl, { popup: popup, onSelect: select });
  else mapEl.innerHTML = '<p class="pf-empty">Map unavailable.</p>';

  function fromHash() {
    var hash = decodeURIComponent(location.hash.slice(1));
    return races.filter(function (r) { return r.key === hash || r.slug === hash; })[0];
  }

  window.addEventListener("hashchange", function () {
    var r = fromHash();
    if (r && r !== selected) { select(r); scrollToDetail(); }
  });

  $('[data-f="country"]').value = filters.country;
  var linked = fromHash();
  selected = linked || filtered()[0] || races[0] || null;
  refresh();
  renderDetail();
  if (overview && selected) overview.highlight(selected);
  if (linked) $("[data-detail]").scrollIntoView({ behavior: "instant", block: "start" });
})();
