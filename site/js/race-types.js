// Single definition of the race types used across the site (races page and dashboard).
// Their colours live in the $race-type-colors map in _sass/pages/_platform.scss.
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.RaceTypes = factory();
})(this, function () {
  "use strict";

  var LABELS = {
    trail: "Trail",
    road: "Road",
    ultra: "Ultra",
    backyard: "Backyard",
    halfmarathon: "Half marathon",
    marathon: "Marathon"
  };

  // A race can have several types, e.g. a trail ultra is both "trail" and "ultra".
  function of(race) {
    var tags = race.tags || [];
    var isTrail = tags.indexOf("trailrunning") > -1;
    var types = [];
    if (tags.indexOf("backyard-ultra") > -1) types.push("backyard");
    if (isTrail) types.push("trail");
    if (tags.indexOf("ultrarunning") > -1 || Number(race.distance) >= 50) types.push("ultra");
    if (tags.indexOf("halfmarathon") > -1) types.push("halfmarathon");
    if (tags.indexOf("marathon") > -1) types.push("marathon");
    if (!isTrail) types.push("road");
    return types;
  }

  // The one type used for a race's marker and badge: "road" only when nothing more specific applies.
  function primary(types) {
    return types.filter(function (t) { return t !== "road"; })[0] || "road";
  }

  return { LABELS: LABELS, of: of, primary: primary };
});
