// Client-side pager for server-rendered lists: <div data-paginate="5"> shows 5 direct children per page.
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

    function show(page, scroll) {
      items.forEach(function (item, i) { item.hidden = Math.floor(i / size) !== page; });
      var html = '<button type="button" class="pf-pill" data-page="' + (page - 1) + '"' + (page === 0 ? " disabled" : "") + ' aria-label="Previous page">&lsaquo;</button>';
      for (var p = 0; p < pages; p++) {
        html += '<button type="button" class="pf-pill' + (p === page ? " is-active" : "") + '" data-page="' + p + '"' + (p === page ? ' aria-current="page"' : "") + ">" + (p + 1) + "</button>";
      }
      html += '<button type="button" class="pf-pill" data-page="' + (page + 1) + '"' + (page === pages - 1 ? " disabled" : "") + ' aria-label="Next page">&rsaquo;</button>';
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
