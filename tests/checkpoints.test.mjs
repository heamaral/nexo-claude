import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fixture, command, seed, claim } from './helpers.mjs';
import { Store } from '../plugins/nexo/runtime/store.mjs';
import { Checkpoints, syncCommand } from '../plugins/nexo/runtime/checkpoints.mjs';

const git = (cwd, ...args) =>
  execFileSync('git', ['-C', cwd, ...args], {
    encoding: 'utf8',
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
function repository(root, remote) {
  git(root, 'init', '-q');
  git(root, 'config', 'user.name', 'Nexo Test');
  git(root, 'config', 'user.email', 'test@example.invalid');
  git(root, 'remote', 'add', 'origin', remote);
}
test('branch checkpoint round trip, remote outage, competing publishers and paused recovery', async () => {
  const a = fixture(),
    b = fixture(),
    r = fixture();
  const remote = path.join(r.root, 'origin.git');
  const branch = 'refs/heads/nexo/state';
  const head = () => git(remote, 'rev-parse', branch);
  let writer, other;
  try {
    git(r.root, 'init', '--bare', '-q', remote);
    repository(a.root, remote);
    repository(b.root, remote);
    fs.writeFileSync(path.join(a.root, 'code.txt'), 'staged code');
    git(a.root, 'add', 'code.txt');
    const index = git(a.root, 'write-tree'),
      codeBranch = git(a.root, 'symbolic-ref', 'HEAD');
    seed(a.store);
    await a.store.migrateHistory();
    const live = a.store.claim(claim());
    a.store.close();
    await assert.rejects(syncCommand(a.root, 'enable'), (e) => e.code === 'ACTIVE_LEASES');
    writer = new Store(a.root);
    writer.release(live.token);
    writer.close();
    const first = await syncCommand(a.root, 'enable');
    assert.equal(head(), first.tip);
    assert.equal(git(remote, 'ls-tree', '--name-only', branch), 'project.sqlite');
    assert.equal(git(a.root, 'write-tree'), index);
    assert.equal(git(a.root, 'symbolic-ref', 'HEAD'), codeBranch);
    assert.equal(fs.existsSync(path.join(a.root, '.nexo', 'project.sqlite')), false);
    b.store.close();
    fs.rmSync(path.join(b.root, '.nexo/local/state.sqlite'));
    fs.copyFileSync(
      path.join(a.root, '.nexo/project.json'),
      path.join(b.root, '.nexo/project.json'),
    );
    assert.throws(
      () => new Store(b.root),
      (e) => e.code === 'CHECKPOINT_REQUIRED',
    );
    const pulled = await syncCommand(b.root, 'pull');
    assert.equal(pulled.automatic, false);
    assert.equal(pulled.events, 8);
    other = new Store(b.root);
    assert.equal(other.get('tokens').data.title, 'Single-use tokens');
    assert.equal(other.agents().length, 0);
    assert.equal(new Checkpoints(other).status().state, 'disabled');
    other.close();
    await syncCommand(b.root, 'enable');
    assert.equal(head(), first.tip);
    writer = new Store(a.root);
    const automatic = new Checkpoints(writer);
    command(writer, 'delivery', 'local', { title: 'Local' });
    fs.renameSync(remote, remote + '.offline');
    try {
      await automatic.tick();
      assert.equal(automatic.status().state, 'retrying');
      assert.equal(writer.get('local').data.title, 'Local');
    } finally {
      fs.renameSync(remote + '.offline', remote);
    }
    await Promise.all([automatic.tick(), automatic.tick()]);
    const second = head();
    assert.notEqual(second, first.tip);
    assert.equal(git(remote, 'rev-list', '--count', branch), '2');
    assert.equal(automatic.status().pending, false);
    await automatic.tick();
    assert.equal(head(), second);
    other = new Store(b.root);
    command(other, 'delivery', 'remote', { title: 'Remote' });
    const competing = new Checkpoints(other);
    await competing.tick();
    assert.equal(competing.status().state, 'paused');
    assert.equal(competing.status().error, 'REMOTE_DIVERGED');
    assert.equal(head(), second);
    await competing.stop();
    other.close();
    const combined = await syncCommand(b.root, 'pull');
    assert.deepEqual(combined.conflicts, []);
    await syncCommand(b.root, 'push');
    assert.equal(git(remote, 'rev-list', '--count', branch), '3');
    await automatic.stop();
    writer.close();
    await syncCommand(a.root, 'pull');
    writer = new Store(a.root);
    assert.equal(writer.get('local').data.title, 'Local');
    assert.equal(writer.get('remote').data.title, 'Remote');
    writer.close();
    git(a.root, 'remote', 'set-url', 'origin', path.join(r.root, 'another.git'));
    await assert.rejects(syncCommand(a.root, 'push'), (e) => e.code === 'REMOTE_CHANGED');
    await syncCommand(a.root, 'disable');
    writer = new Store(a.root);
    assert.equal(new Checkpoints(writer).status().state, 'disabled');
  } finally {
    writer?.close();
    other?.close();
    a.close();
    b.close();
    r.close();
  }
});
