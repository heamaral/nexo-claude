import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import fs from 'node:fs';
import { spawnSync } from 'node:child_process';
import { Store } from '../plugins/nexo/runtime/store.mjs';
import { startServer } from '../plugins/nexo/runtime/server.mjs';
import { fixture, seed, claim } from './helpers.mjs';
test('bundled MCP speaks official protocol and validates tool input', async () => {
  const f = fixture();
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: ['--disable-warning=ExperimentalWarning', path.resolve('plugins/nexo/runtime/mcp.mjs')],
    cwd: f.root,
    env: { ...process.env, CLAUDE_PROJECT_DIR: f.root },
    stderr: 'pipe',
  });
  const client = new Client({ name: 'nexo-test', version: '1.0.0' });
  try {
    await client.connect(transport);
    const tools = await client.listTools();
    assert.ok(tools.tools.some((t) => t.name === 'board_open'));
    assert.ok(tools.tools.some((t) => t.name === 'claim'));
    const invalid = await client.callTool({
      name: 'command',
      arguments: { op: 'remove-everything' },
    });
    assert.equal(invalid.isError, true);
  } finally {
    await client.close();
    f.close();
  }
});

test('maintenance through MCP protects active leases, restores the verified backup and stops idempotently', async () => {
  const f = fixture();
  seed(f.store);
  f.store.close();
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [path.resolve('plugins/nexo/runtime/mcp.mjs')],
    cwd: f.root,
    env: { ...process.env, NEXO_PROJECT_ROOT: f.root },
    stderr: 'pipe',
  });
  const client = new Client({ name: 'nexo-maintenance-test', version: '1' });
  const call = async (action) => {
    const result = await client.callTool({ name: 'maintenance', arguments: { action } });
    if (result.isError) throw new Error(result.content[0].text);
    return JSON.parse(result.content[0].text);
  };
  const registry = path.join(f.root, '.nexo/local/server.json');
  let service, restored;
  try {
    await client.connect(transport);
    assert.equal((await call('status')).storage, 'legacy');
    assert.equal((await call('stop')).stopped, false);
    assert.equal(fs.existsSync(registry), false);
    service = await startServer(f.root);
    const lease = service.store.claim(claim());
    await assert.rejects(call('migrate'), /ACTIVE_LEASES/);
    await assert.rejects(call('stop'), /ACTIVE_LEASES/);
    assert.ok(fs.existsSync(registry));
    service.store.release(lease.token);
    const before = service.store.events();
    const snapshot = await client.callTool({ name: 'snapshot', arguments: {} });
    assert.equal(JSON.parse(snapshot.content[0].text).snapshot.dirty, false);
    const migrated = await call('migrate');
    await service.close();
    assert.equal(fs.existsSync(registry), false);
    assert.equal(migrated.removed, before.length);
    assert.equal(migrated.history, 'sqlite-v1');
    restored = new Store(migrated.backup);
    assert.deepEqual(restored.events(), before);
    assert.equal((await call('migrate')).alreadyMigrated, true);
    assert.equal((await call('status')).storage, 'sqlite-v1');
    service = await startServer(f.root);
    // Stretch the interval between registry removal and writer release. The MCP
    // client runs in a separate process and must wait for both.
    const closeStore = service.store.close.bind(service.store);
    service.store.close = () => {
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 250);
      closeStore();
    };
    assert.equal((await call('stop')).stopped, true);
    for (const event of ['Stop', 'SessionEnd']) {
      const hook = spawnSync(
        process.execPath,
        [path.resolve('plugins/nexo/runtime/cli.mjs'), 'hook'],
        {
          cwd: f.root,
          env: { ...process.env, NEXO_PROJECT_ROOT: f.root },
          input: JSON.stringify({ session_id: 'test', hook_event_name: event, cwd: f.root }),
          encoding: 'utf8',
          windowsHide: true,
        },
      );
      assert.equal(hook.status, 0, hook.stderr);
      assert.equal(fs.existsSync(registry), false);
    }
    assert.equal((await call('stop')).stopped, false);
    assert.equal(fs.existsSync(registry), false);
  } finally {
    restored?.close();
    await service?.close();
    await client.close();
    f.close();
  }
});

test('backup failure leaves legacy files and manifest recoverable', async () => {
  const f = fixture();
  const create = fs.mkdtempSync;
  try {
    seed(f.store);
    await f.store.snapshot();
    const files = fs.readdirSync(f.store.eventsDir);
    fs.mkdtempSync = (prefix, ...args) => {
      if (String(prefix).endsWith('migration-')) throw new Error('backup disk full');
      return create(prefix, ...args);
    };
    await assert.rejects(f.store.migrateHistory(), /backup disk full/);
    assert.deepEqual(fs.readdirSync(f.store.eventsDir), files);
    assert.equal(
      JSON.parse(fs.readFileSync(path.join(f.root, '.nexo/project.json'))).history,
      undefined,
    );
  } finally {
    fs.mkdtempSync = create;
    f.close();
  }
});
