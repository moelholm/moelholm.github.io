// Only promote unambiguous, labelled results from the athlete's own notes.
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory(require("./platform-core.js"));
  else root.RaceStory = factory(root.PlatformCore);
})(this, function (Core) {
  "use strict";

  function finishTime(line) {
    var field = /^(official(?: time)?|chip time|time|result):\s*(.+?)\*?$/i.exec(line);
    if (!field) return null;
    var label = /^official/i.test(field[1]) ? "Official time" : /^chip/i.test(field[1]) ? "Chip time" : "Race time";
    var value = field[2].replace(/\s+/g, "").toLowerCase();
    var clock = /^(?:(\d+):)?([0-5]?\d):([0-5]\d)$/.exec(value);
    var seconds;
    if (clock && label !== "Race time") {
      // The two-field official times are relay legs in minutes and seconds.
      seconds = Number(clock[1] || 0) * 3600 + Number(clock[2]) * 60 + Number(clock[3]);
    } else if (/^(?:\d+h(?:[0-5]?\dm(?:[0-5]?\ds)?)?|[0-5]?\dm[0-5]?\ds)$/.test(value)) {
      seconds = Core.seconds(value);
    }
    if (!Number.isSafeInteger(seconds) || seconds <= 0) return null;
    return { label: label, value: Core.clock(seconds) };
  }

  function placing(line) {
    var result = /^[^\p{L}\d]*(?:race )?(?:result|position)(\*?):\s*(.+)$/iu.exec(line);
    // Accept a first-person finish sentence, not a mention of another runner or a tentative result.
    var prose = /(?:^|[.!]\s+)(?:I )?(?:came in|finished|placed) (\d+)(?:st|nd|rd|th) (?:out of|of) (\d+) (runners|finishers|starters)[\s.!\p{Extended_Pictographic}\p{Emoji_Modifier}\uFE0F]*$/iu.exec(line);
    if (!result && !prose) return null;
    var value = result ? result[2] : "";
    var participants = /^(\d+) \(\d+ signed up, (\d+) participants\)$/i.exec(value);
    var shared = /^(\d+) \(shared with \d+ others\) of (\d+)\**$/i.exec(value);
    var pair = /^(\d+)(?:st|nd|rd|th)?\s*(?:out of |of |#|\/)\s*(\d+(?:[.,]\d{3})*)\**\s*(finishers|starters)?\**\s*(.*)$/i.exec(value);
    var match = participants || shared || pair || prose;
    if (!match) return null;
    var place = Number(match[1]), total = Number(match[2].replace(/[.,]/g, ""));
    if (place < 1 || place > total || !Number.isSafeInteger(total)) return null;
    var label = participants ? "participants" : shared ? "shared" : (match[3] || "").toLowerCase();
    // A new sentence is part of the story, not a qualifier on the result.
    var tail = match[4] || "";
    var suffix = tail.split(/\.\s+/, 1)[0];
    var ahead = /^\((\d+) ran (?:further|faster|further\/faster)(?: ish)?\)$/i.exec(suffix);
    var aside = ((result && result[1] && /^\([^()]+\)$/.test(suffix)) || /^[-–—] +/.test(suffix)) &&
      /\p{Extended_Pictographic}/u.test(suffix) && !/[?\d]|\b(?:teams?|relay|age|group|category|women|men|male|female|estimate\w*|provisional|unsure|maybe|ish|approx\w*)\b/i.test(suffix);
    var starters = /^\((\d+) starters\)$/i.exec(suffix);
    if (starters) label += (label ? " · " : "") + starters[1] + " starters";
    // Only known factual annotations can accompany a placing. Other prose stays in the notes.
    else if (suffix && !aside && !(ahead && Number(ahead[1]) === place - 1) &&
      !/^\(\+?\d+ DNFs?\):?$/i.test(suffix) &&
      !/^\(\d+(?:st|nd|rd|th) in my age group\)$/i.test(suffix) &&
      !/^\(finishers - \d+ signed up\)$/i.test(suffix) &&
      !/^\(official: \d+(?:\.\d+)?K 🔁 \d+ loops\)$/i.test(suffix)) return null;
    return { place: place, total: total, label: label, keep: !!(prose || shared || participants || (tail && tail !== starters?.[0])) };
  }

  function parse(text) {
    var lines = (text || "").split(/\r?\n/);
    var times = [], positions = [];
    lines.forEach(function (line, index) {
      var time = finishTime(line.trim());
      if (time) times.push(Object.assign({ index: index }, time));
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
