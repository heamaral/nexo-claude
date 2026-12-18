import http from 'node:http';
import { Checkpoints } from './checkpoints.js';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { Store } from './store.js';
import { VERSION } from './version.js';
import { NexoError, assert } from './model.js';
import { atomicWrite, localDir, loadConfig } from './project.js';
import { readRegistry, probeRegistry, processAlive } from './registry.js';

export async function startServer(
  root: string,
  options: { token?: string; port?: number; assets?: string; registry?: boolean } = {},
) {
  root = fs.realpathSync.native(root);
  if (options.registry !== false) {
    const prior = readRegistry(root);
    if (prior)
      assert(
        !(await probeRegistry(prior)) && (prior.writerProtocol === 2 || !processAlive(prior.pid)),
        'SERVER_ALREADY_RUNNING',
        'A registered Nexo process still owns this directory. Connect through the client for a graceful handoff.',
        503,
      );
  }
  const store = new Store(root),
    token = options.token ?? crypto.randomBytes(32).toString('base64url'),
    instance = crypto.randomUUID();
  const checkpoints = new Checkpoints(store);
  const assets = options.assets ?? path.join(path.dirname(fileURLToPath(import.meta.url)), 'web');
  const streamExpiry = new WeakMap<http.ServerResponse, string>();
  const clients = new Set<http.ServerResponse>(),
    tickets = new Map<string, number>();
  // Local only. The snapshot worker copies an explicit allowlist of tables.
  store.db.exec(
    'CREATE TABLE IF NOT EXISTS board_sessions(digest TEXT PRIMARY KEY, expires INTEGER NOT NULL)',
  );
  const ttl = 8 * 3600_000;
  const sessionKey = (cookie: string) =>
    crypto
      .createHash('sha256')
      .update(root + '\0' + store.config.id + '\0' + cookie)
      .digest('hex');
  const renew = (cookie: string, res: http.ServerResponse) => {
    store.db
      .prepare('INSERT OR REPLACE INTO board_sessions VALUES(?,?)')
      .run(sessionKey(cookie), Date.now() + ttl);
    res.setHeader(
      'Set-Cookie',
      cookieName + '=' + cookie + '; HttpOnly; SameSite=Strict; Path=/; Max-Age=' + ttl / 1000,
    );
  };
  // Cookies are not isolated by TCP port. Give each project/check-out its own name.
  const cookieName =
    'nexo_' +
    crypto
      .createHash('sha256')
      .update(root + '\0' + store.config.id)
      .digest('hex')
      .slice(0, 16);
  let origin = '',
    error: string | undefined,
    shuttingDown = false;
  let closing: Promise<void> | undefined;
  const measurements = new WeakMap<http.ServerResponse, { start: number; route: string }>();
  const metricRoutes = new Set(
    [
      'health',
      'bootstrap',
      'state',
      'changes',
      'diagnostics',
      'executions',
      'search',
      'events',
      'shutdown',
      'ticket',
      'command',
      'query',
      'batch',
      'schedule',
      'workspace',
      'reconcile',
      'usage',
      'telemetry-clear',
      'run-check',
      'executions-export',
      'quick',
      'claim',
      'heartbeat',
      'release',
      'session-end',
      'hook',
      'snapshot',
      'resolve',
    ].map((v) => '/api/' + v),
  );
  let telemetry = false;
  try {
    telemetry = store.coordination.config().telemetry;
  } catch {
    /* Report invalid optional configuration through diagnostics. */
  }
  const send = (res: http.ServerResponse, status: number, body: unknown) => {
    const output = JSON.stringify(body),
      measure = measurements.get(res);
    if (telemetry && measure)
      try {
        store.coordination.observe(
          `${measure.route}:${status}`,
          Buffer.byteLength(output),
          performance.now() - measure.start,
        );
      } catch {
        telemetry = false; /* Optional measurements never deny coordination. */
      }
    if (shuttingDown) res.setHeader('Connection', 'close');
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(output);
  };
  let lastPresence = '';
  const broadcast = (durable = true) => {
    if (!clients.size) return;
    const payload = JSON.stringify({
      revision: store.revision,
      durableRevision: store.durableRevision,
      instance,
      ...(durable
        ? {}
        : { agents: store.agents().map(({ token: _, ...a }) => a), project: store.config }),
      error,
      snapshot: store.snapshots.state(),
    });
    if (!durable && payload === lastPresence) return;
    lastPresence = durable ? '' : payload;
    for (const res of clients) {
      if (res.destroyed || res.writableEnded) {
        clients.delete(res);
        continue;
      }
      if (res.writableLength > 65536) {
        res.destroy();
        clients.delete(res);
      } else
        res.write(
          `id: ${instance}:${store.revision}\nevent: ${durable ? 'change' : 'presence'}\ndata: ${payload}\n\n`,
        );
    }
  };
  store.onChange = broadcast;
  store.snapshots.onChange = () => broadcast(false);
  async function readBody(req: http.IncomingMessage) {
    let size = 0;
    const chunks: Buffer[] = [];
    for await (const chunk of req) {
      size += chunk.length;
      assert(size <= 262144, 'BODY_LIMIT', 'Body exceeds 256 KiB', 413);
      chunks.push(chunk);
    }
    try {
      return JSON.parse(Buffer.concat(chunks).toString('utf8'));
    } catch {
      throw new NexoError('INVALID_JSON', 'Invalid JSON', 400);
    }
  }
  const server = http.createServer(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader(
      'Content-Security-Policy',
      "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
    );
    try {
      const url = new URL(req.url ?? '/', origin);
      measurements.set(res, {
        start: performance.now(),
        route: metricRoutes.has(url.pathname) ? url.pathname : 'other',
      });
      assert(req.headers.host === new URL(origin).host, 'HOST_DENIED', 'Invalid Host', 403);
      assert(
        !req.headers.origin || req.headers.origin === origin,
        'ORIGIN_DENIED',
        'Invalid Origin',
        403,
      );
      assert(
        !req.headers['sec-fetch-site'] ||
          ['same-origin', 'none'].includes(String(req.headers['sec-fetch-site'])),
        'CROSS_SITE',
        'Cross-site request blocked',
        403,
      );
      if (url.pathname === '/api/health' && req.method === 'GET')
        return send(res, 200, { instance, version: VERSION, draining: shuttingDown });
      const bearer = req.headers.authorization?.startsWith('Bearer ')
        ? req.headers.authorization.slice(7)
        : '';
      const candidate = Buffer.from(bearer),
        secret = Buffer.from(token);
      const privileged =
        candidate.length === secret.length && crypto.timingSafeEqual(candidate, secret);
      const cookie = String(req.headers.cookie ?? '').match(
        new RegExp('(?:^|;\\s*)' + cookieName + '=([a-zA-Z0-9_-]+)'),
      )?.[1];
      const expiry = cookie
        ? Number(
            store.db
              .prepare('SELECT expires FROM board_sessions WHERE digest=?')
              .get(sessionKey(cookie))?.expires ?? 0,
          )
        : 0;
      const loggedIn = expiry > Date.now();
      if (
        loggedIn &&
        cookie &&
        req.method === 'GET' &&
        url.pathname.startsWith('/api/') &&
        expiry - Date.now() < ttl - 3600_000
      )
        renew(cookie, res);
      if (url.pathname === '/api/bootstrap' && req.method === 'POST') {
        const body = await readBody(req);
        assert(
          typeof body.ticket === 'string' && (tickets.get(body.ticket) ?? 0) > Date.now(),
          'AUTH_REQUIRED',
          'Link expired. Open /board again.',
          401,
        );
        tickets.delete(body.ticket);
        const session = crypto.randomBytes(32).toString('base64url');
        renew(session, res);
        return send(res, 200, { ok: true });
      }
      if (url.pathname.startsWith('/api/')) {
        assert(privileged || loggedIn, 'AUTH_REQUIRED', 'Local authentication required', 401);
        if (req.method === 'GET' && url.pathname === '/api/checkpoints')
          return send(res, 200, checkpoints.status());
        if (req.method === 'GET' && url.pathname === '/api/session')
          return send(res, 200, { instance });
        if (req.method === 'GET' && url.pathname === '/api/state')
          return send(res, 200, {
            ...store.state(),
            checkpoints: checkpoints.status(),
            durableRevision: store.durableRevision,
            instance,
            runtimeVersion: VERSION,
            healthError: error ?? null,
            snapshot: store.snapshots.state(),
          });
        if (req.method === 'GET' && url.pathname === '/api/changes') {
          const result = store.coordination.query({
            view: 'changes',
            sinceRevision: Number(url.searchParams.get('since') ?? 0),
          }) as any;
          return send(res, 200, {
            ...result,
            resetRequired: result.resetRequired || url.searchParams.get('instance') !== instance,
            instance,
            eventCount: Number(store.db.prepare('SELECT COUNT(*) n FROM events').get()?.n),
            project: store.config,
            conflicts: store.conflicts(),
            snapshot: store.snapshots.state(),
            healthError: error ?? null,
          });
        }
        if (req.method === 'GET' && url.pathname === '/api/diagnostics') {
          await store.coordination.refreshChecks();
          return send(res, 200, {
            ...store.coordination.diagnostics(),
            runtimeVersion: VERSION,
            checkpoints: checkpoints.status(),
          });
        }
        if (req.method === 'GET' && url.pathname === '/api/executions')
          return send(
            res,
            200,
            store.coordination.query({
              view: 'executions',
              id: url.searchParams.get('taskId') ?? undefined,
            }),
          );
        if (req.method === 'GET' && url.pathname === '/api/search')
          return send(res, 200, store.search(url.searchParams.get('q') ?? ''));
        if (req.method === 'GET' && url.pathname === '/api/events') {
          assert(clients.size < 64, 'CAPACITY', 'Too many board connections', 429);
          res.writeHead(200, {
            'Content-Type': 'text/event-stream',
            Connection: 'keep-alive',
            'X-Accel-Buffering': 'no',
          });
          res.write('retry: 1500\n\n');
          clients.add(res);
          if (!privileged && cookie) streamExpiry.set(res, sessionKey(cookie));
          res.write(`id: ${instance}:${store.revision}\nevent: change\ndata: {}\n\n`);
          req.on('close', () => clients.delete(res));
          return;
        }
        assert(
          req.method === 'POST' && privileged,
          'READ_ONLY',
          'The board is read-only. Make changes through Claude.',
          403,
        );
        if (url.pathname === '/api/shutdown') {
          if (req.headers['x-nexo-require-idle'] === '1') {
            store.requireIdle();
            assert(
              !store.snapshots.state().dirty,
              'SNAPSHOT_PENDING',
              'New work arrived during shutdown. Retry when idle.',
            );
          }
          send(res, 200, { ok: true });
          void close().catch((e) => console.error('Nexo shutdown:', String(e)));
          return;
        }
        const body = await readBody(req);
        // Recheck after body parsing: shutdown can begin while a request is streaming.
        assert(
          !shuttingDown,
          'SERVER_DRAINING',
          'Nexo is draining this instance before handoff. Retry through the client.',
          503,
        );
        assert(
          !error ||
            ['/api/heartbeat', '/api/release', '/api/session-end', '/api/ticket'].includes(
              url.pathname,
            ),
          'PROJECT_UNHEALTHY',
          error ?? 'Synchronization error',
        );
        if (url.pathname === '/api/ticket') {
          const ticket = crypto.randomBytes(32).toString('base64url');
          tickets.set(ticket, Date.now() + 60_000);
          return send(res, 200, { url: origin + '/#ticket=' + ticket });
        }
        if (url.pathname === '/api/command') {
          await store.coordination.prepareCommands([body]);
          assert(!shuttingDown, 'SERVER_DRAINING', 'Coordinator is draining', 503);
          return send(res, 200, store.execute(body));
        }
        if (url.pathname === '/api/query') {
          if (body.view === 'changes' && body.instance !== instance)
            return send(res, 200, {
              apiVersion: 2,
              instance,
              durableRevision: store.durableRevision,
              resetRequired: true,
              entities: [],
            });
          if (['task', 'diagnostics'].includes(body.view))
            await store.coordination.refreshChecks(body.view === 'task' ? body.id : undefined);
          return send(res, 200, {
            ...store.coordination.query(body),
            instance,
            ...(body.view === 'diagnostics' ? { checkpoints: checkpoints.status() } : {}),
          });
        }
        if (url.pathname === '/api/batch') {
          assert(
            Array.isArray(body.commands) && body.commands.length <= 100,
            'BATCH_LIMIT',
            'Use at most 100 commands',
            400,
          );
          await store.coordination.prepareCommands(body.commands);
          assert(!shuttingDown, 'SERVER_DRAINING', 'Coordinator is draining', 503);
          return send(res, 200, store.coordination.batch(body));
        }
        if (url.pathname === '/api/schedule') {
          assert(
            body.deliveryId === undefined || typeof body.deliveryId === 'string',
            'INVALID_DELIVERY',
            'deliveryId must be a string',
            400,
          );
          const result = store.coordination.schedule(body.deliveryId);
          return send(
            res,
            200,
            store.coordination.page(
              result.tasks,
              (await import('./coordination.js')).querySchema.parse(body.query ?? {}),
              { advisory: result.advisory, dispatch: result.dispatch, capacity: result.capacity },
              true,
            ),
          );
        }
        if (url.pathname === '/api/workspace')
          return send(res, 200, await store.coordination.registerWorkspace(body));
        if (url.pathname === '/api/reconcile') {
          assert(typeof body.adapterId === 'string', 'ADAPTER_REQUIRED', 'adapterId required', 400);
          return send(res, 200, store.coordination.reconcile(body.adapterId));
        }
        if (url.pathname === '/api/usage') return send(res, 200, store.coordination.usage(body));
        if (url.pathname === '/api/telemetry-clear')
          return send(res, 200, store.coordination.clearTelemetry());
        if (url.pathname === '/api/run-check')
          return send(res, 200, await store.coordination.runCheck(body));
        if (url.pathname === '/api/executions-export')
          return send(res, 200, store.coordination.exportExecutions());
        if (url.pathname === '/api/quick') return send(res, 200, store.quick(body));
        if (url.pathname === '/api/claim') {
          const lease = store.claim(body);
          return send(res, 200, { ...lease, taskVersion: store.get(lease.taskId)?.version });
        }
        if (url.pathname === '/api/heartbeat') {
          assert(typeof body.token === 'string', 'INVALID_TOKEN', 'Token required', 400);
          const a = store.heartbeat(body.token, body.activity);
          return send(res, 200, {
            agentId: a.agentId,
            executionId: a.executionId,
            taskId: a.taskId,
            fence: a.fence,
            expiresAt: a.expiresAt,
            state: a.state,
          });
        }
        if (url.pathname === '/api/release') {
          assert(typeof body.token === 'string', 'INVALID_TOKEN', 'Token required', 400);
          return send(res, 200, store.release(body.token));
        }
        if (url.pathname === '/api/session-end') {
          assert(typeof body.sessionId === 'string', 'INVALID_SESSION', 'Session required', 400);
          store.releaseSession(body.sessionId);
          return send(res, 200, { ok: true });
        }
        if (url.pathname === '/api/hook') {
          assert(
            typeof body.sessionId === 'string' && typeof body.agentId === 'string',
            'INVALID_ACTOR',
            'Identity required',
            400,
          );
          const actors = store
            .agents()
            .filter((a) => a.agentId === body.agentId && a.sessionId === body.sessionId);
          if (['Stop', 'SubagentStop'].includes(body.event)) {
            // Other hooks can veto Stop. Explicit release or final SessionEnd
            // ends ownership; otherwise the bounded lease expires naturally.
            return send(res, 200, { ok: true, releaseDeferred: true });
          }
          if (body.event === 'StopFailure') {
            for (const a of actors) store.release(a.token);
            return send(res, 200, { ok: true });
          }
          if (body.event === 'SessionEnd') {
            store.releaseSession(body.sessionId);
            return send(res, 200, { ok: true });
          }
          if (['PreToolUse', 'PostToolUse', 'PostToolUseFailure'].includes(body.event)) {
            if (
              body.event !== 'PreToolUse' &&
              body.toolUseId &&
              store.coordination.deduplicateHook(
                `${body.sessionId}:${body.agentId}:${body.event}:${body.toolUseId}`,
              )
            )
              return send(res, 200, { ok: true, duplicate: true });
            const a = actors.find((a) => a.state === 'working');
            if (
              body.event === 'PreToolUse' &&
              ['Write', 'Edit', 'MultiEdit', 'Bash', 'PowerShell'].includes(body.toolName)
            )
              assert(
                a,
                'CLAIM_REQUIRED',
                'Use claim for tracked work or quick for a standalone minor edit or inspection. agentId=' +
                  body.agentId,
              );
            if (
              a &&
              body.event === 'PreToolUse' &&
              ['Write', 'Edit', 'MultiEdit'].includes(body.toolName)
            ) {
              assert(a.role !== 'reviewer', 'READ_ONLY_CLAIM', 'Reviewers have no write scope');
              assert(typeof body.filePath === 'string', 'PATH_REQUIRED', 'File path required', 400);
              const workspace =
                typeof body.workspace === 'string' ? fs.realpathSync.native(body.workspace) : root;
              const registered = a.workspaceId
                ? store.coordination.workspace(a.workspaceId)?.path
                : root;
              assert(
                workspace === registered,
                'WORKSPACE_MISMATCH',
                'Register the effective worktree and include workspaceId in the claim',
              );
              const absolute = path.resolve(workspace, body.filePath),
                relative = path.relative(workspace, absolute).replaceAll('\\', '/');
              assert(
                (relative && !relative.startsWith('../') && !path.isAbsolute(relative)) ||
                  store.coordination.allowedExternal(a, absolute),
                'SCOPE_DENIED',
                'File is outside the workspace',
              );
              assert(
                store.coordination.allowedExternal(a, absolute) ||
                  a.scopes.some(
                    (scope) =>
                      scope === '.' || relative === scope || relative.startsWith(scope + '/'),
                  ),
                'SCOPE_DENIED',
                'File is outside the registered scope',
              );
              let parent = path.dirname(absolute);
              while (parent !== workspace) {
                if (fs.existsSync(parent))
                  assert(
                    !fs.lstatSync(parent).isSymbolicLink(),
                    'SYMLINK_DENIED',
                    'Do not write through symlinks',
                  );
                const up = path.dirname(parent);
                if (up === parent) break;
                parent = up;
              }
              if (fs.existsSync(absolute))
                assert(
                  !fs.lstatSync(absolute).isSymbolicLink(),
                  'SYMLINK_DENIED',
                  'Do not write through symlinks',
                );
            }
            if (a)
              store.heartbeat(
                a.token,
                body.toolName ? `Using ${String(body.toolName).slice(0, 80)}` : undefined,
              );
          }
          return send(res, 200, { ok: true });
        }
        if (url.pathname === '/api/snapshot') {
          await store.snapshot();
          return send(res, 200, { ok: true, snapshot: store.snapshots.state() });
        }
        if (url.pathname === '/api/resolve') {
          assert(
            Array.isArray(body.eventIds) &&
              body.eventIds.every((v: unknown) => typeof v === 'string'),
            'INVALID_RESOLUTION',
            'eventIds required',
            400,
          );
          store.resolve(body.eventIds);
          return send(res, 200, { ok: true });
        }
        return send(res, 404, { error: 'NOT_FOUND' });
      }
      assert(req.method === 'GET' || req.method === 'HEAD', 'METHOD', 'Invalid method', 405);
      const files: Record<string, [string, string]> = {
        '/': ['index.html', 'text/html; charset=utf-8'],
        '/app.js': ['app.js', 'application/javascript'],
        '/app.css': ['app.css', 'text/css; charset=utf-8'],
      };
      const entry = files[url.pathname];
      assert(entry, 'NOT_FOUND', 'File not found', 404);
      const content = fs.readFileSync(path.join(assets, entry[0]));
      res.writeHead(200, { 'Content-Type': entry[1] });
      res.end(req.method === 'HEAD' ? undefined : content);
    } catch (e) {
      const err = e as any;
      send(res, err.status ?? (err.name === 'ZodError' ? 400 : 500), {
        error: err.code ?? 'INVALID_REQUEST',
        message: err instanceof Error ? err.message : 'Internal error',
        details: err.details,
      });
    }
  });
  server.requestTimeout = 15_000;
  server.headersTimeout = 10_000;
  server.maxHeadersCount = 50;
  try {
    const listen = (port: number) =>
      new Promise<void>((resolve, reject) => {
        server.once('error', reject);
        server.listen(port, '127.0.0.1', () => {
          server.off('error', reject);
          resolve();
        });
      });
    const last = Number(
      store.db.prepare("SELECT value FROM meta WHERE key='boardPort'").get()?.value,
    );
    try {
      await listen(
        options.port ?? (Number.isInteger(last) && last >= 1024 && last <= 65535 ? last : 0),
      );
    } catch (err) {
      if (
        options.port !== undefined ||
        !['EADDRINUSE', 'EACCES'].includes((err as NodeJS.ErrnoException).code ?? '')
      )
        throw err;
      await listen(0);
    }
    const port = (server.address() as any).port;
    store.db.prepare("INSERT OR REPLACE INTO meta VALUES('boardPort',?)").run(String(port));
    origin = `http://127.0.0.1:${port}`;
    const registry = {
      version: 1,
      writerProtocol: 2,
      runtimeVersion: VERSION,
      pid: process.pid,
      instance,
      port,
      token,
      root,
    };
    if (options.registry !== false)
      atomicWrite(path.join(localDir(root), 'server.json'), JSON.stringify(registry));
  } catch (e) {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    store.close();
    throw e;
  }
  const synchronize = (force = true) => {
    try {
      const config = loadConfig(root);
      try {
        telemetry = store.coordination.config().telemetry;
      } catch {
        telemetry = false;
      }
      assert(
        config.id === store.config.id && config.history === store.config.history,
        'PROJECT_CHANGED',
        'Project identity changed. Restart the service in the correct directory.',
      );
      if (JSON.stringify(config) !== JSON.stringify(store.config)) {
        store.config = config;
        store.changed(false);
      }
      store.sync(force);
      store.readResolutions();
      if (error) {
        error = undefined;
        broadcast();
      }
    } catch (e) {
      const next = String(e);
      if (error !== next) {
        error = next;
        broadcast();
      }
    }
  };
  let reconcile: NodeJS.Timeout | undefined;
  let watcher: fs.FSWatcher | undefined;
  try {
    if (!store.config.history)
      watcher = fs.watch(store.eventsDir, (_, name) => {
        if (!store.historyChanged(name)) return;
        clearTimeout(reconcile);
        reconcile = setTimeout(synchronize, 150);
      });
  } catch (e) {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    if (options.registry !== false)
      fs.rmSync(path.join(localDir(root), 'server.json'), { force: true });
    store.close();
    throw e;
  }
  let tick = 0;
  const periodic = setInterval(() => {
    tick++;
    synchronize(!!error || tick % 20 === 0);
    store.snapshots.verify();
    broadcast(false);
    for (const [k, expiry] of tickets) if (expiry < Date.now()) tickets.delete(k);
    if (tick % 20 === 0)
      store.db.prepare('DELETE FROM board_sessions WHERE expires<=?').run(Date.now());
  }, 3000);
  periodic.unref();
  const heartbeat = setInterval(() => {
    for (const res of clients) {
      const key = streamExpiry.get(res);
      if (
        key &&
        !store.db
          .prepare('SELECT 1 FROM board_sessions WHERE digest=? AND expires>?')
          .get(key, Date.now())
      ) {
        clients.delete(res);
        res.end();
      } else res.write(': heartbeat\n\n');
    }
  }, 15000);
  heartbeat.unref();
  function close(): Promise<void> {
    if (closing) return closing;
    shuttingDown = true;
    closing = (async () => {
      store.snapshots.pause();
      clearTimeout(reconcile);
      clearInterval(periodic);
      clearInterval(heartbeat);
      watcher?.close();
      for (const client of clients) client.end();
      clients.clear();
      // Drain accepted HTTP work before capturing the final durable generation.
      // Explicitly close idle keep-alive sockets; health probes cannot pin handoff.
      const drained = new Promise<void>((resolve) => server.close(() => resolve()));
      server.closeIdleConnections();
      await drained;
      await checkpoints.stop();
      try {
        await store.snapshot();
      } catch (e) {
        console.error(
          'Nexo snapshot pending at shutdown; live SQLite/outbox preserved:',
          String(e),
        );
      }
      const file = path.join(localDir(root), 'server.json');
      try {
        if (
          options.registry !== false &&
          JSON.parse(fs.readFileSync(file, 'utf8')).instance === instance
        )
          fs.rmSync(file);
      } catch {}
      store.close();
    })();
    return closing;
  }
  store.snapshots.start();
  checkpoints.start();
  const port = (server.address() as any).port;
  const registry = {
    version: 1,
    writerProtocol: 2,
    runtimeVersion: VERSION,
    pid: process.pid,
    instance,
    port,
    token,
    root,
  };
  return { server, store, registry, origin, close };
}
