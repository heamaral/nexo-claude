import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { chromium } from '@playwright/test';
import { startServer } from '../plugins/nexo/runtime/server.mjs';
import { fixture, seed, claim, command } from './helpers.mjs';
test('real board: live agents, themes, modals, flow, mobile and reduced motion', async () => {
  fs.mkdirSync('test-results', { recursive: true });
  const f = fixture();
  f.store.close();
  let s = await startServer(f.root, { registry: false });
  let browser;
  try {
    browser = await chromium.launch({
      headless: true,
      ...(process.env.CI ? {} : { channel: 'msedge' }),
    });
    const page = await browser.newPage({
      viewport: { width: 1440, height: 1000 },
      colorScheme: 'dark',
    });
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    const headers = {
      Authorization: 'Bearer ' + s.registry.token,
      'Content-Type': 'application/json',
    };
    const ticket = await (
      await fetch(s.origin + '/api/ticket', { method: 'POST', headers, body: '{}' })
    ).json();
    await page.goto(ticket.url);
    await page.getByText('Your next step starts here.').waitFor();
    seed(s.store);
    s.store.claim(claim());
    s.store.claim(
      claim('form', {
        agentId: 'agent-ui',
        teamId: 'frontend',
        name: 'Frontend agent',
        scopes: ['src/ui'],
      }),
    );
    await page.getByRole('button', { name: /Open delivery/ }).click();
    await page.getByRole('heading', { name: 'Password recovery', exact: true }).waitFor();
    await page
      .getByRole('button', { name: /Single-use tokens/ })
      .first()
      .click();
    await page.locator('dialog[open]').waitFor();
    assert.ok(await page.getByText('Token expires and cannot be reused').isVisible());
    await page.keyboard.press('Escape');
    await page.getByRole('button', { name: 'View workflow', exact: true }).click();
    await page.getByText('A workflow that fits the project').waitFor();
    await page
      .getByText('Acceptance criteria and tests passed on the integrated version')
      .waitFor();
    await page.keyboard.press('Escape');
    await page.getByRole('tab', { name: 'Teams', exact: true }).click();
    await page.getByText('Backend agent', { exact: true }).waitFor();
    assert.equal(await page.locator('.team-card .orbit').count(), 2);
    await page.screenshot({ path: 'test-results/board-dark.png', fullPage: true });
    await page.getByRole('button', { name: 'Switch to light theme' }).click();
    assert.equal(await page.locator('html').getAttribute('data-theme'), 'light');
    await page.screenshot({ path: 'test-results/board-light.png', fullPage: true });
    await page.getByRole('tab', { name: 'Board', exact: true }).click();
    const before = await page
      .locator('.task-card .orbit rect')
      .first()
      .evaluate((e) => getComputedStyle(e).strokeDashoffset);
    await page.waitForTimeout(150);
    const after = await page
      .locator('.task-card .orbit rect')
      .first()
      .evaluate((e) => getComputedStyle(e).strokeDashoffset);
    assert.notEqual(before, after);
    await page.emulateMedia({ reducedMotion: 'reduce' });
    assert.equal(
      await page
        .locator('.task-card .orbit rect')
        .first()
        .evaluate((e) => getComputedStyle(e).animationName),
      'none',
    );
    const task = s.store.get('form');
    command(
      s.store,
      'task',
      'form',
      { description: 'Live update received by the board' },
      'update',
      { leaseToken: s.store.agents().find((a) => a.taskId === 'form').token },
    );
    await page.getByText('Live update received by the board', { exact: true }).waitFor();
    const requests = [];
    const observe = (r) => requests.push(new URL(r.url()).pathname);
    page.on('request', observe);
    const formAgent = s.store.agents().find((a) => a.taskId === 'form');
    s.store.heartbeat(formAgent.token, 'Presence-only refresh');
    await page.waitForTimeout(350);
    page.off('request', observe);
    assert.ok(!requests.includes('/api/state'), 'heartbeats must not reload the full board');
    assert.ok(!requests.includes('/api/changes'), 'heartbeats use a small presence event');
    await page.getByRole('button', { name: /Project coordination/ }).click();
    await page.getByRole('heading', { name: 'Runtime health' }).waitFor();
    await page.getByText('Canonical coordinator', { exact: true }).waitFor();
    await page.screenshot({ path: 'test-results/runtime-diagnostics.png', fullPage: true });
    await page.keyboard.press('Escape');
    await s.store.snapshot();
    const rename = fs.promises.rename;
    try {
      fs.promises.rename = async () => {
        throw Object.assign(new Error('Browser fixture I/O failure'), { code: 'EIO' });
      };
      command(
        s.store,
        'delivery',
        'delivery',
        { description: 'Recover account access securely.' },
        'update',
      );
      await assert.rejects(s.store.snapshot(), (e) => e.code === 'SNAPSHOT_PENDING');
      await page.getByText('Snapshot awaiting publication', { exact: true }).waitFor();
      assert.equal(await page.locator('.error').count(), 0);
      assert.equal(await page.locator('.snapshot-warning').count(), 1);
      await page.screenshot({ path: 'test-results/snapshot-warning.png', fullPage: true });
    } finally {
      fs.promises.rename = rename;
    }
    await s.store.snapshot();
    await page.locator('.snapshot-warning').waitFor({ state: 'detached' });
    const originalOrigin = s.origin;
    await s.close();
    s = await startServer(f.root, { registry: false });
    assert.equal(s.origin, originalOrigin);
    command(
      s.store,
      'task',
      'form',
      { description: 'Reconnected without opening a new board' },
      'update',
      { leaseToken: formAgent.token },
    );
    await page
      .getByText('Reconnected without opening a new board', { exact: true })
      .waitFor({ timeout: 15000 });
    await page.getByText('Live', { exact: true }).first().waitFor();
    assert.equal(new URL(page.url()).hash, '');
    for (const width of [1024, 768, 390, 320]) {
      await page.setViewportSize({ width, height: 900 });
      assert.ok(
        await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
        JSON.stringify(
          await page.evaluate(() => ({
            width: innerWidth,
            scroll: document.documentElement.scrollWidth,
            items: [...document.querySelectorAll('body *')]
              .map((e) => ({
                tag: e.tagName,
                cls: typeof e.className === 'string' ? e.className : 'svg',
                right: e.getBoundingClientRect().right,
                width: e.getBoundingClientRect().width,
              }))
              .filter((e) => e.right > innerWidth + 1)
              .slice(0, 18),
          })),
        ),
      );
      await page
        .getByRole('button', { name: /Single-use tokens/ })
        .first()
        .click();
      assert.ok(
        await page.locator('dialog').evaluate((e) => e.getBoundingClientRect().width <= innerWidth),
      );
      await page.keyboard.press('Escape');
    }
    await page.screenshot({ path: 'test-results/board-mobile.png', fullPage: true });
    assert.deepEqual(errors, []);
  } finally {
    await browser?.close();
    await s.close();
    f.close();
  }
});
