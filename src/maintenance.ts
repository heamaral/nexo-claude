import fs from 'node:fs';
import path from 'node:path';
import { loose } from './history.js';
import { compareVersions } from './version.js';
import { setTimeout as delay } from 'node:timers/promises';
import { sendRequest } from './client.js';
import { Checkpoints, syncCommand } from './checkpoints.js';
import { acquireStartup, tryLock } from './locks.js';
import { assert } from './model.js';
import { loadConfig } from './project.js';
import { probeRegistry, readRegistry, type Registry } from './registry.js';
import { Store } from './store.js';

export const operations = [
  'stop',
  'migrate',
  'status',
  'enable',
  'disable',
  'push',
  'pull',
] as const;
type Operation = (typeof operations)[number];

async function stopIdle(root: string, live: Registry) {
  // Older coordinators lack the atomic idle check on shutdown.
  if (compareVersions(live.runtimeVersion!, '1.1.0-rc.4') < 0) {
    const summary = await sendRequest(live, 'query', { view: 'summary', limit: 1 });
    assert(summary.agents === 0, 'ACTIVE_LEASES', 'Finish active assignments before maintenance.');
  }
  await sendRequest(live, 'snapshot', {});
  await sendRequest(live, 'shutdown', {});
  const deadline = Date.now() + 30000;
  // Shutdown removes the registry before closing SQLite and releasing the writer.
  // Keep the startup lock through both steps, including when talking to old servers.
  for (;;) {
    if (!readRegistry(root)) {
      const unlock = tryLock(root, 'writer');
      if (unlock) {
        unlock();
        return;
      }
    }
    assert(
      Date.now() < deadline,
      'DRAIN_TIMEOUT',
      'The board is still shutting down. Check /nexo:version before retrying.',
    );
    await delay(75);
  }
}

export async function maintain(root: string, action: Operation) {
  assert(operations.includes(action), 'INVALID_ACTION', 'Unknown maintenance operation');
  const release = await acquireStartup(root);
  try {
    const config = loadConfig(root);
    const registered = readRegistry(root);
    const live = registered && (await probeRegistry(registered));
    if (action === 'status') {
      if (live) return sendRequest(live, 'checkpoints');
      if (config.history !== 'sqlite-branch-v1')
        return { storage: config.history ?? 'legacy', state: 'disabled', pending: false };
      const store = new Store(root);
      try {
        return new Checkpoints(store).status();
      } finally {
        store.close();
      }
    }
    if (action !== 'migrate' && action !== 'stop') {
      assert(config.history, 'HISTORY_FORMAT', 'Run /nexo:migrate first.');
      assert(
        action !== 'push' || config.history === 'sqlite-branch-v1',
        'SYNC_DISABLED',
        'Enable sync before pushing.',
      );
    }
    if (action === 'migrate' && config.history) {
      const events = path.join(root, '.nexo', 'events');
      if (!fs.existsSync(events) || !fs.readdirSync(events).some((name) => loose.test(name))) {
        if (!fs.existsSync(path.join(root, '.nexo', 'resolutions.json')))
          return { history: config.history, alreadyMigrated: true, removed: 0 };
      }
    }
    if (live) await stopIdle(root, live);
    if (action === 'stop') {
      if (!live) {
        const unlock = tryLock(root, 'writer');
        assert(
          unlock,
          'WRITER_BUSY',
          'Coordinator is unavailable but a writer still owns the project.',
        );
        unlock();
      }
      return { ok: true, stopped: !!live, server: 'offline' };
    }
    if (action !== 'migrate') return await syncCommand(root, action);
    const store = new Store(root);
    try {
      return await store.migrateHistory();
    } finally {
      store.close();
    }
  } finally {
    release();
  }
}
