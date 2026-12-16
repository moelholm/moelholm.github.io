// Only promote unambiguous, labelled results from the athlete's own notes.
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.RaceStory = factory();
})(this, function () {
  "use strict";

  function placing(line) {
    var result = /^[^\p{L}\d]*(?:race )?(?:result|position)\*?:\s*(.+)$/iu.exec(line);
    if (!result) return null;
    var value = result[1];
    var participants = /^(\d+) \(\d+ signed up, (\d+) participants\)$/i.exec(value);
    var shared = /^(\d+) \(shared with \d+ others\) of (\d+)\**$/i.exec(value);
    var pair = /^(\d+)(?:st|nd|rd|th)?\s*(?:out of |of |#|\/)\s*(\d+(?:[.,]\d{3})*)\**\s*(finishers|starters)?\**\s*(.*)$/i.exec(value);
    var match = participants || shared || pair;
    if (!match) return null;
    var place = Number(match[1]), total = Number(match[2].replace(/[.,]/g, ""));
    if (place < 1 || place > total || !Number.isSafeInteger(total)) return null;
    var label = participants ? "participants" : shared ? "shared" : (pair[3] || "").toLowerCase();
    var suffix = match[4] || "";
    var starters = /^\((\d+) starters\)$/i.exec(suffix);
    if (starters) label += (label ? " · " : "") + starters[1] + " starters";
    // Preserve extra context, but don't promote estimates, team results or disputed placings.
    else if (suffix && (/\?|\b(?:provisional|estimate|ish|unsure|disputed)\b/i.test(suffix) ||
      !/^(?:\(.*(?:DNFs?|age group|loops|signed up)\b.*\):?|[.-] .+)$/i.test(suffix))) return null;
    return { place: place, total: total, label: label, keep: !!(shared || participants || (suffix && !starters)) };
  }

  function parse(text) {
    var lines = (text || "").split(/\r?\n/);
    var times = [], positions = [];
    lines.forEach(function (line, index) {
      var time = /^\s*(official(?: time)?|chip time):\s*((?:\d+:)?[0-5]?\d:[0-5]\d|\d+h\s*[0-5]?\dm(?:\s*[0-5]?\ds)?)\*?\s*$/i.exec(line);
      if (time) {
        times.push({ index: index, label: /^chip/i.test(time[1]) ? "Chip time" : "Official time", value: time[2] });
      }
      var position = placing(line.trim());
      if (position) positions.push(Object.assign({ index: index }, position));
    });
    var time = times.length === 1 ? times[0] : null;
    var position = positions.length === 1 ? positions[0] : null;
    if (time) lines[time.index] = "";
    if (position && !position.keep) lines[position.index] = "";
    return { time: time, position: position, notes: lines.join("\n").trim() };
  }

  return { parse: parse };
});
