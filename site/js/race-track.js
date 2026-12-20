// Track point layout: latitude, longitude, cumulative metres, altitude metres, elapsed seconds.
(function () {
  "use strict";

  function download(race, points, start, breaks) {
    var track = points.map(function (p, i) {
      return (breaks.has(i) ? "</trkseg><trkseg>" : "") + '<trkpt lat="' + p[0] + '" lon="' + p[1] + '">' +
        (p[3] != null ? "<ele>" + p[3] + "</ele>" : "") +
        (p[4] != null && Number.isFinite(start) ? "<time>" + new Date(start + p[4] * 1000).toISOString() + "</time>" : "") + "</trkpt>";
    }).join("\n");
    var xml = '<?xml version="1.0" encoding="UTF-8"?><gpx xmlns="http://www.topografix.com/GPX/1/1" version="1.1" creator="Race log"><trk><name>' +
      PlatformCharts.esc(race.title) + "</name><trkseg>" + track + "</trkseg></trk></gpx>";
    var link = document.createElement("a");
    link.href = URL.createObjectURL(new Blob([xml], { type: "application/gpx+xml" }));
    link.download = race.key + ".gpx";
    link.click();
    setTimeout(function () { URL.revokeObjectURL(link.href); }, 1000);
  }

  function bind(panel, map, race, points, start, zone, gaps) {
    var breaks = new Set(gaps);
    var total = 0, index = 0, marker, clock;
    var positions = points.map(function (p) { return [p[0], p[1]]; });
    var distances = points.map(function (p, i) {
      if (p[2] != null) total = p[2];
      else if (i && !breaks.has(i)) {
        var rad = Math.PI / 180, last = positions[i - 1];
        var a = Math.sin((p[0] - last[0]) * rad / 2) ** 2 +
          Math.cos(last[0] * rad) * Math.cos(p[0] * rad) * Math.sin((p[1] - last[1]) * rad / 2) ** 2;
        total += 12742000 * Math.asin(Math.min(1, Math.sqrt(a)));
      }
      return total;
    });
    var profile = panel.querySelector("[data-route-profile]"), svg, dot, vertices;
    var climbed = 0;
    var gains = points.map(function (p, i) {
      if (!Number.isFinite(p[3]) || climbed === null) return climbed = null;
      if (i && !breaks.has(i)) climbed += Math.max(0, p[3] - points[i - 1][3]);
      return climbed;
    });
    if (points.every(function (p) { return Number.isFinite(p[3]); })) {
      profile.innerHTML = PlatformCharts.profile(points.map(function (p) { return p[3]; }), distances);
      svg = profile.querySelector("svg");
      dot = svg.querySelector("[data-profile-dot]");
      vertices = svg.querySelector("polyline").points;
    }
    var hint = svg ? "Tap the route or elevation profile, or drag either dot." :
      "Tap the route or drag the dot. No aligned elevation samples are available.";
    panel.insertAdjacentHTML("beforeend", '<p class="pf-note">' + hint + '</p><input class="pf-track-slider" type="range" min="0" max="' + (points.length - 1) +
      '" value="0" aria-label="Position along the recorded route"><p data-track-readout></p><button class="pf-btn" type="button" data-gpx>Download GPX</button>');
    var slider = panel.querySelector("input"), readout = panel.querySelector("[data-track-readout]");
    if (Number.isFinite(start)) clock = new Intl.DateTimeFormat("en-GB", {
      timeZone: zone || "UTC", day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit", second: "2-digit", timeZoneName: "short"
    });
    function select(i) {
      index = i;
      var p = points[i], facts = [(distances[i] / 1000).toFixed(2) + " km", p[4] == null ? "Elapsed time unavailable" : PlatformCore.clock(p[4]) + " elapsed"];
      if (p[3] != null) facts.push(p[3] + " m elevation");
      if (gains[i] !== null) facts.push("≈ " + PlatformCore.fmt(Math.round(gains[i])) + " m climbed");
      if (clock && p[4] != null) facts.push(clock.format(start + p[4] * 1000));
      readout.textContent = facts.join(" · ");
      slider.value = i;
      slider.setAttribute("aria-valuetext", readout.textContent);
      if (marker) marker.setLatLng(positions[i]);
      if (dot) {
        var vertex = vertices.getItem(i);
        dot.setAttribute("cx", vertex.x);
        dot.setAttribute("cy", vertex.y);
      }
    }
    if (map) {
      if (race.trackUrl) RaceMaps.drawRoute(map, positions, gaps);
      marker = L.marker(positions[0], { draggable: true, keyboard: false, title: "Drag along the route",
        icon: L.divIcon({ className: "pf-track-dot", iconSize: [18, 18] }) }).addTo(map);
      function snap(at) {
        var best = Infinity, nearest = index, cos = Math.cos(at.lat * Math.PI / 180);
        positions.forEach(function (p, i) {
          var d = Math.pow(p[0] - at.lat, 2) + Math.pow((p[1] - at.lng) * cos, 2);
          if (d < best || (d === best && Math.abs(i - index) < Math.abs(nearest - index))) { best = d; nearest = i; }
        });
        select(nearest);
      }
      map.on("click", function (e) { snap(e.latlng); });
      marker.on("drag", function () { snap(marker.getLatLng()); });
    }
    if (svg) {
      function seek(e) {
        var rect = svg.getBoundingClientRect(), fraction = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
        var target = fraction * total, lo = 0, hi = points.length - 1;
        while (lo < hi) { var mid = (lo + hi) >> 1; if (distances[mid] < target) lo = mid + 1; else hi = mid; }
        select(lo && target - distances[lo - 1] < distances[lo] - target ? lo - 1 : lo);
      }
      svg.onpointerdown = function (e) { svg.setPointerCapture(e.pointerId); seek(e); };
      svg.onpointermove = function (e) { if (svg.hasPointerCapture(e.pointerId)) seek(e); };
    }
    slider.oninput = function () { select(Number(slider.value)); };
    panel.querySelector("[data-gpx]").onclick = function () { download(race, points, start, breaks); };
    select(0);
  }

  async function mount(panel, map, race) {
    if (race.trackUrl) {
      var track;
      try {
        var res = await fetch(race.trackUrl);
        if (!res.ok) throw new Error("HTTP " + res.status);
        track = await res.json();
      } catch (error) {
        if (!panel.isConnected) return;
        panel.insertAdjacentHTML("beforeend", '<p class="pf-note">Recorded route unavailable. <button class="pf-pill" type="button">Retry</button></p>');
        var notice = panel.lastElementChild;
        notice.querySelector("button").onclick = function () { notice.remove(); mount(panel, map, race); };
        if (map && RaceMaps.located(race)) map.setView([race.lat, race.lng], 11);
        return;
      }
      if (!panel.isConnected) return;
      if (track) {
        bind(panel, map, race, track.points, Date.parse(track.start), track.zone, track.breaks);
        return;
      }
    }
    var line = PlatformCore.decodePolyline(race.route);
    if (line.length > 1 && window.L) bind(panel, map, race, line, NaN, "");
  }

  window.RaceTrack = { mount: mount };
})();
