import { createRequire as __createRequire } from 'node:module'; const require = __createRequire(import.meta.url);

// src/snapshot-worker.ts
import crypto from "node:crypto";
import { workerData, parentPort } from "node:worker_threads";
import { DatabaseSync } from "node:sqlite";
import fs from "node:fs";
var { file, temp, schema, project } = workerData;
var source = new DatabaseSync(file, { readOnly: true, timeout: 5e3 });
var target = new DatabaseSync(temp);
try {
  source.exec("BEGIN");
  target.exec("PRAGMA synchronous=FULL;");
  target.exec(schema);
  target.exec("BEGIN; INSERT INTO meta VALUES('schema','1')");
  for (const [table, columns, values] of [
    ["entities", "kind,id,version,data,updated_at", "?,?,?,?,?"],
    ["events", "id,command_id,event", "?,?,?,1"],
    ["conflicts", "event_id,reason", "?,?"],
    ["resolutions", "event_id", "?"]
  ]) {
    const read = source.prepare("SELECT " + columns + " FROM " + table + " ORDER BY 1");
    const write = target.prepare("INSERT INTO " + table + " VALUES(" + values + ")");
    const keys = columns.split(",");
    for (const row of read.iterate()) write.run(...keys.map((key) => row[key]));
  }
  const generation = source.prepare("SELECT value FROM meta WHERE key='generation'").get()?.value;
  const put = target.prepare("INSERT INTO meta VALUES(?,?)");
  put.run("project", project);
  put.run("generation", generation);
  const digest = crypto.createHash("sha256");
  for (const row of target.prepare("SELECT json_extract(event,'$.hash') AS checksum FROM events ORDER BY id").iterate())
    digest.update(String(row.checksum));
  const ids = target.prepare("SELECT event_id FROM resolutions ORDER BY event_id").all().map((r) => r.event_id);
  put.run("digest", digest.update(JSON.stringify(ids)).digest("hex"));
  parentPort.postMessage(generation);
  source.exec("ROLLBACK");
  target.exec(
    "INSERT INTO search(id,title,description) SELECT id,json_extract(data,'$.title'),json_extract(data,'$.description') FROM entities;COMMIT;PRAGMA optimize;"
  );
  if (target.prepare("PRAGMA quick_check").get()?.quick_check !== "ok")
    throw new Error("Snapshot integrity check failed");
} finally {
  source.close();
  target.close();
}
var fd = fs.openSync(temp, "r+");
try {
  fs.fsyncSync(fd);
} finally {
  fs.closeSync(fd);
}
