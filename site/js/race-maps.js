// Leaflet maps for the races page: an overview of every race and a route map for one race.
(function () {
  "use strict";

  var TILES = "https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png";
  var ATTRIBUTION = '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors';

  function located(r) { return r.lat !== "" && r.lng !== ""; }
  function point(r) { return [Number(r.lat), Number(r.lng)]; }

  function baseMap(el) {
    var map = L.map(el, { scrollWheelZoom: false });
    L.tileLayer(TILES, { attribution: ATTRIBUTION, maxZoom: 18 }).addTo(map);
    return map;
  }

  function markerIcon(r, active) {
    var size = active ? 16 : 10;
    return L.divIcon({
      className: "pf-marker pf-marker--" + RaceTypes.primary(r.types) + (active ? " is-active" : ""),
      iconSize: [size, size]
    });
  }

  function clusterIcon(cluster) {
    var count = cluster.getChildCount(), size = count < 10 ? 24 : 30;
    return L.divIcon({ className: "pf-cluster", html: "<span>" + count + "</span>", iconSize: [size, size] });
  }

  // Every race as a type-coloured dot. Nearby races cluster; races at the same spot spiderfy.
  function overview(el, options) {
    var map = baseMap(el).setView([56, 11], 5);
    var cluster = L.markerClusterGroup({ showCoverageOnHover: false, maxClusterRadius: 40, iconCreateFunction: clusterIcon }).addTo(map);
    var markers = {}, activeKey = null;

    function show(races) {
      cluster.clearLayers();
      markers = {};
      var list = races.filter(located);
      list.forEach(function (r) {
        var marker = L.marker(point(r), { title: r.title, icon: markerIcon(r, r.key === activeKey) })
          .bindPopup(options.popup(r), { autoPanPaddingTopLeft: [56, 12] })
          .on("click", function () { options.onSelect(r); });
        marker.race = r;
        markers[r.key] = marker;
        cluster.addLayer(marker);
      });
      if (list.length) map.fitBounds(L.latLngBounds(list.map(point)), { padding: [30, 30], maxZoom: 9 });
    }

    function highlight(r) {
      [activeKey, r && r.key].forEach(function (key) {
        var marker = markers[key];
        if (marker) marker.setIcon(markerIcon(marker.race, r && key === r.key));
      });
      activeKey = r ? r.key : null;
    }

    return { show: show, highlight: highlight };
  }

  function drawRoute(map, line, gaps) {
    var start = 0;
    (gaps || []).concat(line.length).forEach(function (end) {
      L.polyline(line.slice(start, end), { className: "pf-route", weight: 4 }).addTo(map);
      start = end;
    });
    L.circleMarker(line[line.length - 1], { className: "pf-route__finish", radius: 6 }).addTo(map);
    L.circleMarker(line[0], { className: "pf-route__start", radius: 6 }).addTo(map);
    map.fitBounds(L.latLngBounds(line), { padding: [20, 20] });
  }

  function route(el, r) {
    var map = baseMap(el);
    if (r.route) drawRoute(map, PlatformCore.decodePolyline(r.route));
    else if (!r.trackUrl) {
      L.marker(point(r), { icon: markerIcon(r, true) }).addTo(map);
      map.setView(point(r), 11);
    }
    return map;
  }

  window.RaceMaps = { located: located, overview: overview, route: route, drawRoute: drawRoute };
})();
