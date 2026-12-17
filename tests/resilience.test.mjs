import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fixture, command, seed, claim } from './helpers.mjs';
import { Store } from '../plugins/nexo/runtime/store.mjs';
import { startServer } from '../plugins/nexo/runtime/server.mjs';
const file = (f, name = 'project.sqlite') => path.join(f.root, '.nexo', name);
const clone = (from, to) => {
  to.store.close();
  for (const n of ['project.json', 'project.sqlite']) fs.copyFileSync(file(from, n), file(to, n));
  fs.rmSync(file(to, 'local/state.sqlite'));
  return new Store(to.root);
};
test('offline migration, checkout replay, interrupted publication, semantic SQLite merge and damage detection', async () => {
  const a = fixture(),
    b = fixture();
  let other, reopened;
  try {
    seed(a.store);
    const before = a.store.events();
    assert.equal((await a.store.migrateHistory()).removed, 6);
    assert.deepEqual(fs.readdirSync(a.store.eventsDir), []);
    other = clone(a, b);
    assert.deepEqual(other.events(), before);
    assert.deepEqual(other.all(), a.store.all());
    command(other, 'task', 'form', { title: 'Branch' }, 'update');
    await other.snapshot();
    command(a.store, 'task', 'form', { title: 'Local' }, 'update');
    a.store.close();
    reopened = new Store(a.root);
    assert.equal(reopened.get('form').data.title, 'Local');
    const result = await reopened.mergeHistory(file(b));
    assert.equal(result.events, 8);
    assert.equal(result.conflicts.length, 1);
    reopened.resolve([result.conflicts[0].event_id]);
    await reopened.snapshot();
    assert.equal(fs.existsSync(file(a, 'resolutions.json')), false);
    other.close();
    other = clone(a, b);
    assert.equal(other.conflicts().length, 0);
    assert.equal(other.events().length, 8);
    other.close();
    const db = new DatabaseSync(file(b));
    db.exec('DELETE FROM events');
    db.close();
    assert.throws(() => new Store(b.root), /Incomplete/);
  } finally {
    other?.close();
    reopened?.close();
    a.close();
    b.close();
  }
});
test('external replacement cannot overwrite unpublished local work or silently win on restart', async () => {
  const a = fixture(),
    b = fixture();
  let other;
  try {
    seed(a.store);
    await a.store.migrateHistory();
    other = clone(a, b);
    command(other, 'delivery', 'theirs', { title: 'Remote' });
    await other.snapshot();
    command(a.store, 'delivery', 'mine', { title: 'Local' });
    fs.copyFileSync(file(b), file(a));
    await assert.rejects(a.store.snapshot(), (e) => e.code === 'SNAPSHOT_PENDING');
    assert.deepEqual(fs.readFileSync(file(a)), fs.readFileSync(file(b)));
    a.store.close();
    assert.throws(
      () => new Store(a.root),
      (e) => e.code === 'HISTORY_DIVERGED',
    );
    const recovered = new Store(a.root, { mergeCurrent: true });
    try {
      const result = await recovered.mergeHistory(file(a));
      assert.equal(result.conflicts.length, 0);
      assert.equal(recovered.get('mine').data.title, 'Local');
      assert.equal(recovered.get('theirs').data.title, 'Remote');
    } finally {
      recovered.close();
    }
  } finally {
    other?.close();
    a.close();
    b.close();
  }
});
test('quick activity retains fencing, scope and capacity without creating board history', async () => {
  const f = fixture();
  try {
    seed(f.store);
    const input = { sessionId: 'main', agentId: 'solo', name: 'Minor edit', scopes: ['src/api'] };
    const a = f.store.quick(input);
    assert.equal(f.store.quick(input).token, a.token);
    assert.throws(
      () => f.store.claim(claim()),
      (e) => e.code === 'SCOPE_CONFLICT',
    );
    assert.throws(
      () => f.store.quick({ ...input, scopes: ['.'] }),
      (e) => e.code === 'INVALID_SCOPE',
    );
    assert.throws(
      () =>
        command(f.store, 'task', 'tokens', { title: 'wrong' }, 'update', { leaseToken: a.token }),
      (e) => e.code === 'STALE_LEASE',
    );
    f.store.release(a.token);
    assert.throws(
      () => f.store.heartbeat(a.token),
      (e) => e.code === 'STALE_LEASE',
    );
    assert.equal(f.store.events().length, 6);
    assert.equal(f.store.coordination.executions().length, 0);
    fs.writeFileSync(file(f, 'coordination.json'), JSON.stringify({ schema: 1, quickWork: false }));
    assert.throws(
      () => f.store.quick(input),
      (e) => e.code === 'TRACKING_REQUIRED',
    );
  } finally {
    f.close();
  }
});
test('board renews an active session across restart, expires idle access and excludes session data from snapshots', async () => {
  const f = fixture();
  f.store.close();
  let s = await startServer(f.root, { registry: false });
  try {
    const url = s.origin;
    const ticket = await (
      await fetch(url + '/api/ticket', {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + s.registry.token },
        body: '{}',
      })
    ).json();
    const login = await fetch(url + '/api/bootstrap', {
      method: 'POST',
      body: JSON.stringify({
        ticket: new URLSearchParams(new URL(ticket.url).hash.slice(1)).get('ticket'),
      }),
    });
    const Cookie = login.headers.get('set-cookie').split(';')[0];
    await s.close();
    s = await startServer(f.root, { registry: false });
    assert.equal(s.origin, url);
    s.store.db.prepare('UPDATE board_sessions SET expires=?').run(Date.now() + 60000);
    const check = await fetch(url + '/api/session', { headers: { Cookie } });
    assert.equal(check.status, 200);
    assert.match(check.headers.get('set-cookie'), /Max-Age=28800/);
    await s.store.snapshot();
    const db = new DatabaseSync(file(f), { readOnly: true });
    assert.equal(
      db.prepare("SELECT name FROM sqlite_master WHERE name='board_sessions'").get(),
      undefined,
    );
    db.close();
    s.store.db.exec('UPDATE board_sessions SET expires=0');
    assert.equal((await fetch(url + '/api/state', { headers: { Cookie } })).status, 401);
  } finally {
    await s.close();
    f.close();
  }
});

test('a different manifest cannot adopt the previous local database', async () => {
  const a = fixture(),
    b = fixture();
  try {
    seed(a.store);
    await a.store.migrateHistory();
    a.store.close();
    fs.copyFileSync(file(b, 'project.json'), file(a, 'project.json'));
    assert.throws(
      () => new Store(a.root),
      (e) => e.code === 'PROJECT_CHANGED',
    );
  } finally {
    a.close();
    b.close();
  }
});

test('a concurrent write after OS rename but before callback retains the next generation', async () => {
  const f = fixture();
  const rename = fs.promises.rename;
  try {
    seed(f.store);
    await f.store.migrateHistory();
    command(f.store, 'delivery', 'first', { title: 'Before rename' });
    let injected = false;
    fs.promises.rename = async (from, to) => {
      await rename(from, to);
      if (to === file(f) && !injected) {
        injected = true;
        command(f.store, 'delivery', 'second', { title: 'After rename' });
      }
    };
    await f.store.snapshot();
    assert.equal(injected, true);
    assert.equal(f.store.snapshots.state().dirty, true);
    await f.store.snapshot();
    const db = new DatabaseSync(file(f), { readOnly: true });
    try {
      assert.equal(
        db.prepare("SELECT count(*) n FROM entities WHERE id IN ('first','second')").get().n,
        2,
      );
    } finally {
      db.close();
    }
  } finally {
    fs.promises.rename = rename;
    f.close();
  }
});
