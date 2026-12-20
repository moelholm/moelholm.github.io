// SVG chart rendering shared by the dashboard and races pages.
(function () {
  "use strict";

  var PALETTE = ["#10b981", "#22b8cf", "#8b5cf6", "#f59e0b", "#f43f5e", "#64748b"];

  function esc(value) {
    return String(value == null ? "" : value).replace(/[&<>"']/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
    });
  }

  function smoothPath(points) {
    if (points.length < 2) return "";
    var d = "M" + points[0][0] + "," + points[0][1];
    for (var i = 1; i < points.length; i++) {
      var mid = (points[i - 1][0] + points[i][0]) / 2;
      d += " C" + mid + "," + points[i - 1][1] + " " + mid + "," + points[i][1] + " " + points[i][0] + "," + points[i][1];
    }
    return d;
  }

  function niceStep(max) {
    return max <= 5 ? 1 : max <= 10 ? 2 : max <= 25 ? 5 : max <= 50 ? 10 : max <= 100 ? 25 : max <= 250 ? 50 : max <= 600 ? 100 : 250;
  }

  // points: [{label, value, detail, tick?, href?}]; `tick` overrides the axis label (e.g. "" to thin out dense axes) and
  // clicking a bar with an href follows it. Optional segments stack in palette order, in the same units as value.
  function bars(host, points, unit, navigate) {
    var W = Math.max(host.clientWidth, 260), H = 220, L = 36, B = 26, T = 12, R = 6;
    var max = Math.max.apply(null, points.map(function (p) { return p.value; }).concat([1]));
    var step = niceStep(max), top = Math.ceil(max / step) * step;
    var iw = W - L - R, ih = H - T - B, slot = iw / points.length;
    var gradient = host.id ? "pf-bar-" + host.id : "pf-bar";
    var svg = '<svg width="' + W + '" height="' + H + '" viewBox="0 0 ' + W + " " + H + '" role="group" aria-label="' + esc(unit) + ' chart">' +
      '<defs><linearGradient id="' + esc(gradient) + '" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#10b981" stop-opacity=".95"/>' +
      '<stop offset="1" stop-color="#10b981" stop-opacity=".25"/></linearGradient></defs>';
    for (var g = 0; g <= top; g += step) {
      var y = T + ih - (g / top) * ih;
      svg += '<line x1="' + L + '" x2="' + (W - R) + '" y1="' + y + '" y2="' + y + '" class="pf-grid-line"/>' +
        '<text x="' + (L - 6) + '" y="' + (y + 4) + '" text-anchor="end" class="pf-axis">' + g + "</text>";
    }
    var line = [];
    points.forEach(function (p, i) {
      var h = (p.value / top) * ih, w = Math.min(slot * 0.62, 38), x = L + i * slot + (slot - w) / 2, barTop = T + ih - h;
      var attrs = ' class="pf-bar' + (p.href ? " pf-bar--link" : "") + '" tabindex="0" aria-label="' +
        esc(p.label + ": " + (p.displayValue || p.value + " " + unit) + (p.segments ? ". " + p.detail : "")) +
        '"' + (p.href ? ' role="button"' : "") + ' data-i="' + i + '"';
      if (p.segments) {
        var bottom = T + ih;
        svg += "<g" + attrs + ">";
        if (!p.value) {
          svg += '<rect x="' + x + '" y="' + (bottom - 8) + '" width="' + w + '" height="12" fill="transparent"/>' +
            '<rect x="' + x + '" y="' + (bottom - 1) + '" width="' + w + '" height="2" fill="' + PALETTE[5] + '"/>';
        }
        p.segments.forEach(function (value, j) {
          if (!value) return;
          var height = value / top * ih;
          bottom -= height;
          svg += '<rect x="' + x + '" y="' + bottom + '" width="' + w + '" height="' + height + '" fill="' + PALETTE[j] + '"/>';
        });
        svg += "</g>";
      } else {
        svg += "<rect" + attrs + ' x="' + x + '" y="' + barTop + '" width="' + w + '" height="' + Math.max(h, p.value ? 2 : 0) +
          '" rx="4" fill="url(#' + esc(gradient) + ')"/>';
        line.push([x + w / 2, Math.min(barTop, T + ih - 1)]);
      }
      svg += '<text x="' + (x + w / 2) + '" y="' + (H - 7) + '" text-anchor="middle" class="pf-axis">' + esc(p.tick == null ? p.label : p.tick) + "</text>";
    });
    if (line.length) svg += '<path d="' + smoothPath(line) + '" class="pf-line"/>';
    svg += "</svg>";
    host.innerHTML = svg + '<div class="pf-tip" hidden></div>';

    var tip = host.querySelector(".pf-tip");
    host.querySelectorAll(".pf-bar").forEach(function (bar) {
      function show() {
        var p = points[bar.getAttribute("data-i")], rect = bar.getBoundingClientRect(), hostRect = host.getBoundingClientRect();
        tip.innerHTML = "<strong>" + esc(p.label) + " · " + esc(p.displayValue || (PlatformCore.fmt(p.value) + " " + unit)) + "</strong>" +
          (p.detail ? "<br><span>" + esc(p.detail) + "</span>" : "");
        tip.hidden = false;
        tip.style.left = Math.min(Math.max(rect.left - hostRect.left + rect.width / 2, 80), hostRect.width - 80) + "px";
        tip.style.top = Math.max(rect.top - hostRect.top - 8, 0) + "px";
      }
      ["mouseenter", "focus"].forEach(function (name) { bar.addEventListener(name, show); });
      bar.addEventListener("click", function () {
        var href = points[bar.getAttribute("data-i")].href;
        if (!href) show();
        else if (navigate) navigate(href);
        else location.href = href;
      });
      bar.addEventListener("keydown", function (e) {
        if (e.key === "Enter" || e.key === " ") { e.preventDefault(); bar.dispatchEvent(new MouseEvent("click")); }
      });
      ["mouseleave", "blur"].forEach(function (name) { bar.addEventListener(name, function () { tip.hidden = true; }); });
    });
  }

  // parts: [{label, value, sub, href?, swatch?, figure?}]: an href links the legend entry, `swatch` colours the part with the
  // matching .pf-swatch--/.pf-arc-- classes (race and run types) and `figure` replaces the percentage.
  function donut(parts, centerTop, centerBottom) {
    var total = parts.reduce(function (sum, p) { return sum + p.value; }, 0);
    if (!total) return '<p class="pf-empty">No data yet.</p>';
    var R = 54, C = 2 * Math.PI * R, offset = 0, arcs = "";
    parts.forEach(function (p, i) {
      var len = Math.max((p.value / total) * C - 2, 0);
      var paint = p.swatch ? ' class="pf-arc--' + p.swatch + '"' : ' stroke="' + PALETTE[i % PALETTE.length] + '"';
      arcs += '<circle r="' + R + '" cx="70" cy="70" fill="none"' + paint + ' stroke-width="16" stroke-dasharray="' +
        len + " " + (C - len) + '" stroke-dashoffset="' + (-offset) + '" transform="rotate(-90 70 70)"/>';
      offset += (p.value / total) * C;
    });
    var legend = parts.map(function (p, i) {
      var dot = p.swatch ? '<i class="pf-swatch--' + p.swatch + '"></i>' : '<i style="background:' + PALETTE[i % PALETTE.length] + '"></i>';
      var body = dot + "<span><strong>" + esc(p.label) + " · " + esc(p.figure != null ? p.figure : Math.round((p.value / total) * 100) + "%") +
        "</strong><small>" + esc(p.sub) + "</small></span>";
      return "<li>" + (p.href ? '<a href="' + esc(p.href) + '">' + body + "</a>" : body) + "</li>";
    }).join("");
    return '<svg viewBox="0 0 140 140" class="pf-donut__svg" role="img" aria-label="' + esc(centerTop + " " + centerBottom) + '">' + arcs +
      '<text x="70" y="68" text-anchor="middle" class="pf-donut__num">' + esc(centerTop) + "</text>" +
      '<text x="70" y="86" text-anchor="middle" class="pf-donut__cap">' + esc(centerBottom) + "</text></svg>" +
      '<ul class="pf-legend">' + legend + "</ul>";
  }

  // Elevation profile as a text-free area chart (stretches with the container); min and max are shown in HTML.
  function profile(altitudes, distances) {
    var min = Math.min.apply(null, altitudes), max = Math.max.apply(null, altitudes), span = Math.max(max - min, 1);
    var W = 300, H = 80;
    var pts = altitudes.map(function (a, i) {
      var fraction = distances ? distances[i] / (distances[distances.length - 1] || 1) : i / (altitudes.length - 1);
      return [(fraction * W).toFixed(2), (H - 4 - (a - min) / span * (H - 8)).toFixed(1)].join(",");
    });
    return '<svg class="pf-profile" viewBox="0 0 ' + W + " " + H + '" preserveAspectRatio="none" role="img" aria-label="Elevation profile">' +
      '<polygon points="0,' + H + " " + pts.join(" ") + " " + W + "," + H + '" fill="rgba(16,185,129,.25)"/>' +
      '<polyline points="' + pts.join(" ") + '" fill="none" stroke="#10b981" stroke-width="2" vector-effect="non-scaling-stroke"/>' +
      (distances ? '<circle data-profile-dot r="3" fill="white" stroke="#047857"/>' : "") + "</svg>" +
      '<div class="pf-profile__range"><span>Low ' + Math.round(min) + " m</span><span>High " + Math.round(max) + " m</span></div>";
  }

  // Re-run `render` when the container width changes (rotation, window resize).
  function onResize(host, render) {
    var width = host.clientWidth;
    window.addEventListener("resize", function () {
      if (host.clientWidth !== width) { width = host.clientWidth; render(); }
    });
  }

  // Key figure tile shared by the races and training pages; callers escape data in value and sub.
  function stat(label, value, sub) {
    return '<div class="pf-stat"><span>' + label + "</span><strong>" + value + "</strong>" + (sub ? "<small>" + sub + "</small>" : "") + "</div>";
  }

  window.PlatformCharts = { esc: esc, stat: stat, bars: bars, palette: PALETTE, donut: donut, profile: profile, onResize: onResize };
})();
