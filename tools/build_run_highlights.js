// Build only the all-time winners; individual archived sessions stay on demand.
const fs = require("node:fs");
const path = require("node:path");
const core = require("../site/js/platform-core.js");

const source = process.argv[2];
const read = file => JSON.parse(fs.readFileSync(path.join(source, file), "utf8"));
const rows = new Map();
for (const file of ["_data/training.json", ...read("_data/training_history.json").months.map(m => `training/history/${m}.json`)]) {
  for (const a of read(file)) if (a.public === true) rows.set(a.id, a);
}
const runs = core.prepareTraining([...rows.values()], read("_data/races.json")).filter(a => a.runType);
const records = Object.fromEntries(["", ...Object.keys(core.RUN_TYPES)].map(type =>
  [type, core.runHighlights(type ? runs.filter(a => a.runType === type) : runs)]));
fs.writeFileSync(path.join(source, "_data/run_highlights.json"), JSON.stringify(records));
