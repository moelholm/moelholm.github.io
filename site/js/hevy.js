// Parse on demand from the original description, for recent and archived sessions alike.
var Hevy = (function () {
  "use strict";
  var marker = /^logged\s+with\s+(?:https?:\/\/)?(?:www\.)?hevyapp\.com\/?$/i;
  var numbered = /^set\s*(\d+)\s*[:：]\s*(.*)$/i;
  var setLike = /^set\s*\d+\b/i;
  function number(s) { return Number(s.replace(",", ".")); }

  function parseSet(index, value) {
    var set = { number: index }, text = value.trim(), m;
    m = /\s*\[(warm[- ]?up|drop|failure)\]$/i.exec(text);
    if (m) {
      set.type = m[1].toLowerCase().replace(/^warm[- ]?up$/, "warm-up");
      text = text.slice(0, m.index).trim();
    }
    m = /\s*@\s*(\d+(?:[.,]\d+)?)\s*rpe$/i.exec(text);
    if (m) {
      set.rpe = number(m[1]);
      if (set.rpe > 10) return null;
      text = text.slice(0, m.index).trim();
    }
    m = /^(-?\d+(?:[.,]\d+)?)\s*(kg|lbs?)\s*([x×-])\s*(.+)$/i.exec(text);
    if (m) {
      set.weight = number(m[1]);
      set.weightUnit = m[2].toLowerCase().replace("lbs", "lb");
      if (/^[x×]$/i.test(m[3]) && /^\d+(?:\s+reps?)?$/i.test(m[4])) {
        set.reps = parseInt(m[4], 10);
        return set;
      }
      if (m[3] !== "-") return null;
      text = m[4];
    }
    if (!m && /^(\d+)\s*reps?$/i.test(text)) set.reps = parseInt(text, 10);
    else if ((m = /^(\d+(?:[.,]\d+)?)\s*(m|km|mi)$/i.exec(text))) {
      set.distance = number(m[1]);
      set.distanceUnit = m[2].toLowerCase();
    } else if ((m = /^(\d+)\s*(s|sec|min)$/i.exec(text))) {
      set.seconds = Number(m[1]) * (m[2].toLowerCase() === "min" ? 60 : 1);
    } else if ((m = /^(\d+):([0-5]\d)(?::([0-5]\d))?$/.exec(text))) {
      set.seconds = m.slice(1).filter(Boolean).reduce(function (n, part) { return 60 * n + Number(part); }, 0);
    } else return null;
    return set;
  }

  function parse(description) {
    var lines = (description || "").split(/\r?\n/).map(function (s) { return s.trim(); });
    var exercises = [], current, candidate, parsed = 0, unread = 0;
    var start = lines.findIndex(function (line) { return marker.test(line); });
    lines.slice(start + 1).forEach(function (line) {
      if (!line || /^["“]/.test(line)) return;
      if (!setLike.test(line)) { candidate = line; return; }
      var m = numbered.exec(line);
      // Hevy restarts numbering for each exercise. A note between sets isn't a new exercise.
      if (candidate && (!current || /^set\s*0*1\b/i.test(line))) {
        current = { name: candidate, sets: [] };
        exercises.push(current);
      }
      candidate = null;
      var set = m && current && parseSet(Number(m[1]), m[2]);
      if (set) parsed++;
      else unread++;
      if (current) current.sets.push(set || { raw: line });
    });
    if (!parsed && start === -1 && !exercises.length) return null;
    return { status: !parsed ? "unparsed" : unread ? "partial" : "parsed", exercises: exercises };
  }
  return { parse: parse };
}());
if (typeof module !== "undefined" && module.exports) module.exports = Hevy;
