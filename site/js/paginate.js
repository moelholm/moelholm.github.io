// Client-side pager for server-rendered lists: <div data-paginate="25"> shows 25 direct children per page.
(function () {
  "use strict";

  document.querySelectorAll("[data-paginate]").forEach(function (list) {
    var size = Number(list.getAttribute("data-paginate")) || 5;
    var items = Array.prototype.slice.call(list.children);
    var pages = Math.ceil(items.length / size);
    if (pages < 2) return;

    var nav = document.createElement("nav");
    nav.className = "pf-pager";
    nav.setAttribute("aria-label", "Pages");
    list.insertAdjacentElement("afterend", nav);

    function button(page, label, attrs) {
      return '<button type="button" class="pf-pill" data-page="' + page + '"' + (attrs || "") + ">" + label + "</button>";
    }

    // First, last and the current page with its neighbours; gaps become an ellipsis.
    function shown(page) {
      var keep = [0, pages - 1, page - 1, page, page + 1];
      return Array.from({ length: pages }, function (_, p) { return p; }).filter(function (p) { return keep.indexOf(p) > -1; });
    }

    function show(page, scroll) {
      items.forEach(function (item, i) { item.hidden = Math.floor(i / size) !== page; });
      var html = button(page - 1, "&lsaquo;", (page === 0 ? " disabled" : "") + ' aria-label="Previous page"');
      shown(page).forEach(function (p, i, list) {
        if (i && p - list[i - 1] > 1) html += '<span class="pf-pager__gap" aria-hidden="true">&hellip;</span>';
        html += p === page ? button(p, p + 1, ' aria-current="page"').replace("pf-pill", "pf-pill is-active") : button(p, p + 1);
      });
      html += button(page + 1, "&rsaquo;", (page === pages - 1 ? " disabled" : "") + ' aria-label="Next page"');
      nav.innerHTML = html;
      if (scroll) list.scrollIntoView({ behavior: "smooth", block: "start" });
    }

    nav.addEventListener("click", function (e) {
      var btn = e.target.closest("[data-page]");
      if (btn && !btn.disabled) show(Number(btn.getAttribute("data-page")), true);
    });
    show(0, false);
  });
})();
