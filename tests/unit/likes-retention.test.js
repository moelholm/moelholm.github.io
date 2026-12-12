const test = require("node:test");
const assert = require("node:assert/strict");
const { DatabaseSync } = require("node:sqlite");
const { readFileSync } = require("node:fs");
const path = require("node:path");

test("the cleanup removes expired counters without resetting current limits or votes", async () => {
  const { default: worker } = await import("../../tools/cloudflare-likes/worker.js");
  const db = new DatabaseSync(":memory:");
  try {
    db.exec(readFileSync(path.join(__dirname, "../../tools/cloudflare-likes/schema.sql"), "utf8"));
    db.exec("INSERT INTO rate_limits VALUES ('old', 99, 2), ('current', 100, 8)");
    db.exec("INSERT INTO post_voters (slug, voter_hash) VALUES ('post', 'old')");
    const DB = { prepare: sql => ({ bind: minute => ({ run: () => db.prepare(sql).run(minute) }) }) };
    await worker.scheduled({ scheduledTime: 100 * 60000 }, { DB });
    assert.deepEqual(db.prepare("SELECT voter_hash FROM rate_limits").all().map(row => row.voter_hash), ["current"]);
    assert.equal(db.prepare("SELECT count(*) AS n FROM post_voters").get().n, 1);
  } finally { db.close(); }
});
