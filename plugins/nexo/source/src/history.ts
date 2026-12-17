import fs from 'node:fs';
import crypto from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { type Event, assert, commandSchema } from './model.js';

export const loose = /^[0-9a-f-]{36}\.json$/;
export function stamp(file: string) {
  const st = fs.lstatSync(file);
  assert(st.isFile() && !st.isSymbolicLink(), 'INVALID_HISTORY', 'Expected a regular file');
  return [st.ino, st.size, st.mtimeMs, st.ctimeMs].join(':');
}
export function validateEvent(event: Event, projectId: string) {
  const { hash, ...body } = event;
  assert(
    typeof event.id === 'string' &&
      loose.test(event.id + '.json') &&
      event.schema === 1 &&
      event.projectId === projectId &&
      Array.isArray(event.parents) &&
      event.parents.every((p) => typeof p === 'string') &&
      crypto.createHash('sha256').update(JSON.stringify(body)).digest('hex') === hash,
    'INVALID_EVENT',
    'Invalid event integrity or project',
  );
  commandSchema.parse(event.command);
  return event;
}
export function looseEvent(file: string, projectId: string) {
  stamp(file);
  assert(fs.statSync(file).size < 1024 * 1024, 'INVALID_EVENT', 'Invalid event file');
  const e = validateEvent(JSON.parse(fs.readFileSync(file, 'utf8')), projectId);
  assert(file.endsWith(e.id + '.json'), 'INVALID_EVENT', 'Event filename mismatch');
  return e;
}
export function readHistory(file: string, projectId: string) {
  const before = stamp(file);
  const db = new DatabaseSync(file, { readOnly: true, allowExtension: false });
  try {
    db.exec('PRAGMA trusted_schema=OFF;PRAGMA query_only=ON;BEGIN');
    const meta = (key: string) => db.prepare('SELECT value FROM meta WHERE key=?').get(key)?.value;
    const generation = meta('generation');
    assert(
      meta('schema') === '1' &&
        meta('project') === projectId &&
        typeof generation === 'string' &&
        /^[0-9a-f-]{36}$/.test(generation),
      'INVALID_HISTORY',
      'Snapshot identity mismatch',
    );
    assert(
      db.prepare('PRAGMA quick_check').get()?.quick_check === 'ok',
      'INVALID_HISTORY',
      'Corrupt snapshot',
    );
    const events = new Map<string, Event>();
    const digest = crypto.createHash('sha256');
    for (const row of db.prepare('SELECT id,event FROM events ORDER BY id').iterate()) {
      const e = validateEvent(JSON.parse(String(row.event)), projectId);
      assert(row.id === e.id && !events.has(e.id), 'INVALID_HISTORY', 'Duplicate or invalid event');
      events.set(e.id, e);
      digest.update(e.hash);
    }
    const resolutions = db
      .prepare('SELECT event_id FROM resolutions ORDER BY event_id')
      .all()
      .map((r) => String(r.event_id));
    assert(
      digest.update(JSON.stringify(resolutions)).digest('hex') === meta('digest') &&
        before === stamp(file),
      'INVALID_HISTORY',
      'Incomplete or changing history',
    );
    return { events, resolutions, generation, stamp: before };
  } finally {
    db.close();
  }
}
