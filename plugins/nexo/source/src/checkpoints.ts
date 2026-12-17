import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { atomicWrite, gitDirectory } from './project.js';
import { readHistory, stamp } from './history.js';
import { Store } from './store.js';
import { assert, NexoError } from './model.js';

const branch = 'refs/heads/nexo/state';
const oid = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;
const digest = (v: string) => crypto.createHash('sha256').update(v).digest('hex');
type Binding = {
  project: string;
  remote: string;
  tip: string;
  published: string;
  automatic: boolean;
};
const interval = 300_000;

// No checkout, staging area, or local branch is touched. Do not include Git stderr
// in diagnostics: a remote may have credentials embedded in its URL.
function git(root: string, args: string[], input?: string) {
  return new Promise<Buffer>((resolve, reject) => {
    const child = execFile(
      'git',
      ['-C', root, '--no-replace-objects', ...args],
      {
        windowsHide: true,
        timeout: 45000,
        maxBuffer: 96 * 1024 * 1024,
        encoding: 'buffer',
        env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'Never' },
      },
      (error, out) =>
        error
          ? reject(
              new NexoError(
                'GIT_SYNC_FAILED',
                'Git ' +
                  args[0] +
                  ' failed. Check origin, credentials and connectivity. Local work is safe.',
              ),
            )
          : resolve(out),
    );
    child.stdin?.on('error', () => {});
    child.stdin?.end(input);
  });
}
async function text(root: string, args: string[], input?: string) {
  return (await git(root, args, input)).toString().trim();
}
async function origin(root: string) {
  const url = await text(root, ['remote', 'get-url', '--push', '--all', 'origin']);
  const fetch = await text(root, ['remote', 'get-url', 'origin']);
  assert(
    url && url === fetch && !/[\r\n]/.test(url) && !url.startsWith('-'),
    'REMOTE_CONFIG',
    'Use one matching fetch and push URL for origin.',
  );
  return digest(url);
}
async function remoteTip(root: string) {
  const line = await text(root, ['ls-remote', '--refs', 'origin', branch]);
  if (!line) return '';
  const id = line.split('\t')[0];
  assert(
    oid.test(id) && line === id + '\t' + branch,
    'REMOTE_REF',
    'Unexpected state branch response',
  );
  return id;
}
function bindingFile(store: Store) {
  const dir = gitDirectory(store.root);
  assert(dir, 'GIT_REQUIRED', 'Open a Git checkout to use state checkpoints');
  return path.join(dir, 'nexo-sync-' + store.config.id + '.json');
}
function binding(store: Store): Binding | undefined {
  const file = bindingFile(store);
  if (!fs.existsSync(file)) return;
  stamp(file);
  const b = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert(
    b.project === store.config.id &&
      oid.test(b.tip) &&
      typeof b.remote === 'string' &&
      typeof b.automatic === 'boolean',
    'SYNC_BINDING',
    'Invalid private sync settings',
  );
  return b;
}
function save(store: Store, b: Binding) {
  atomicWrite(bindingFile(store), JSON.stringify(b));
}
function sameRemote(previous: Binding | undefined, remote: string) {
  assert(
    !previous || previous.remote === remote,
    'REMOTE_CHANGED',
    'Origin changed. Review it and disable sync before changing publisher.',
  );
}
async function fetchFile(store: Store, tip: string) {
  const root = store.root;
  assert(tip, 'NO_CHECKPOINT', 'No nexo/state checkpoint exists on origin.');
  await git(root, [
    'fetch',
    '--no-tags',
    '--no-recurse-submodules',
    '--no-write-fetch-head',
    'origin',
    branch,
  ]);
  const tree = await text(root, ['ls-tree', tip]);
  const blob = tree.match(/^100644 blob ([0-9a-f]+)\tproject\.sqlite$/)?.[1];
  assert(
    blob && oid.test(blob),
    'INVALID_CHECKPOINT',
    'Expected a dedicated branch containing only project.sqlite',
  );
  const size = Number(await text(root, ['cat-file', '-s', blob]));
  assert(size > 0 && size <= 96 * 1024 * 1024, 'SYNC_SIZE', 'Checkpoint exceeds 96 MiB');
  const file = path.join(store.dir, 'incoming-' + crypto.randomUUID() + '.sqlite');
  try {
    const data = await git(root, ['cat-file', 'blob', blob]);
    assert(data.length === size, 'INVALID_CHECKPOINT', 'Incomplete checkpoint');
    atomicWrite(file, data);
    readHistory(file, store.config.id);
    return file;
  } catch (error) {
    fs.rmSync(file, { force: true });
    throw error;
  }
}

async function publish(store: Store, prior: Binding | undefined, automatic: boolean) {
  assert(
    !store.conflicts().length,
    'MERGE_CONFLICT',
    'Resolve history conflicts before publishing',
  );
  const root = store.root,
    remote = await origin(root);
  sameRemote(prior, remote);
  const tip = await remoteTip(root);
  assert(
    tip === (prior?.tip ?? ''),
    'REMOTE_DIVERGED',
    'Remote history changed. Stop the coordinator and run sync pull before publishing.',
  );
  // Rebuild from the local allowlist before any upload, even if a restored
  // snapshot came from another machine and contains unrecognized extra tables.
  store.snapshots.markDirty();
  await store.snapshot();
  store.sync(false);
  const generation = store.checkpointGeneration();
  if (prior && prior.published === generation) return { ...prior, automatic };
  const file = store.artifact;
  const before = stamp(file);
  assert(fs.statSync(file).size <= 96 * 1024 * 1024, 'SYNC_SIZE', 'Checkpoint exceeds 96 MiB');
  const blob = await text(root, ['hash-object', '-w', '--no-filters', '--', file]);
  store.sync(false);
  assert(
    before === stamp(file) && oid.test(blob),
    'SNAPSHOT_CHANGED',
    'A newer snapshot is available. Retry publishing.',
  );
  const tree = await text(root, ['mktree'], '100644 blob ' + blob + '\tproject.sqlite\n');
  const commit = await text(root, [
    'commit-tree',
    tree,
    ...(tip ? ['-p', tip] : []),
    '-m',
    'Nexo project checkpoint',
  ]);
  assert(
    oid.test(commit) && remote === (await origin(root)),
    'REMOTE_CHANGED',
    'Origin changed during publication',
  );
  // The constructed commit is always a direct child of the observed tip. Compare
  // the exact ref even on first publish so a race or branch deletion cannot win.
  await git(root, [
    '-c',
    'push.followTags=false',
    '-c',
    'remote.origin.mirror=false',
    'push',
    '--recurse-submodules=no',
    '--force-with-lease=' + branch + ':' + tip,
    'origin',
    commit + ':' + branch,
  ]);
  return { project: store.config.id, remote, tip: commit, published: generation, automatic };
}

export async function syncCommand(root: string, action: string) {
  assert(
    ['enable', 'push', 'pull', 'disable'].includes(action),
    'SYNC_ACTION',
    'Use sync enable, push, pull, status or disable.',
  );
  const store = new Store(root, { importing: action === 'pull' });
  try {
    store.requireIdle();
    assert(store.config.history, 'HISTORY_FORMAT', 'Run migrate-history first.');
    const prior = binding(store);
    const dedicated = store.config.history === 'sqlite-branch-v1';
    if (action === 'disable') {
      fs.rmSync(bindingFile(store), { force: true });
      return { automatic: false, storage: store.config.history };
    }
    if (action === 'pull') {
      const remote = await origin(root);
      sameRemote(prior, remote);
      const tip = await remoteTip(root);
      const file = await fetchFile(store, tip);
      try {
        const result = await store.mergeHistory(file);
        const remoteHistory = readHistory(file, store.config.id);
        const local = readHistory(store.artifact, store.config.id);
        const equal =
          local.events.size === remoteHistory.events.size &&
          JSON.stringify(local.resolutions) === JSON.stringify(remoteHistory.resolutions);
        save(store, {
          project: store.config.id,
          remote,
          tip,
          automatic: prior?.automatic ?? false,
          published: equal ? store.checkpointGeneration() : '',
        });
        return { ...result, tip, automatic: prior?.automatic ?? false };
      } finally {
        fs.rmSync(file, { force: true });
      }
    }

    assert(
      action === 'enable' || dedicated,
      'SYNC_DISABLED',
      'Enable dedicated checkpoint storage first.',
    );
    const next = await publish(store, prior, action === 'enable' || !!prior?.automatic);
    save(store, next);
    if (!dedicated) {
      const file = store.artifact;
      const target = path.join(store.dir, 'project.sqlite');
      assert(
        !fs.existsSync(target),
        'CHECKPOINT_EXISTS',
        'A local checkpoint already exists. Preserve it before enabling branch storage.',
      );
      const before = stamp(file);
      atomicWrite(target, fs.readFileSync(file));
      const copy = readHistory(target, store.config.id);
      assert(
        copy.generation === next.published && before === stamp(file),
        'SNAPSHOT_CHANGED',
        'Snapshot changed while enabling sync',
      );
      store.sync(false);
      atomicWrite(
        path.join(root, '.nexo', 'project.json'),
        JSON.stringify({ ...store.config, history: 'sqlite-branch-v1' }, null, 2) + '\n',
      );
      if (before === stamp(file)) fs.unlinkSync(file);
    }
    return { branch: 'nexo/state', tip: next.tip, automatic: next.automatic };
  } finally {
    store.close();
  }
}

export class Checkpoints {
  private job?: Promise<void>;
  private timer?: NodeJS.Timeout;
  private state = 'disabled';
  private failure?: string;
  private closed = false;
  private last?: Binding;
  constructor(private store: Store) {
    if (store.config.history !== 'sqlite-branch-v1') return;
    try {
      this.last = binding(store);
      if (this.last?.automatic) this.state = 'ready';
    } catch {
      this.state = 'paused';
      this.failure = 'SYNC_BINDING';
    }
  }
  status() {
    return {
      storage: this.store.config.history ?? 'legacy',
      state: this.state,
      tip: this.last?.tip,
      error: this.failure,
      pending:
        !!this.last &&
        (this.store.snapshots.state().dirty ||
          this.last.published !== this.store.checkpointGeneration()),
    };
  }
  start() {
    if (this.state !== 'ready') return;
    this.timer = setInterval(() => void this.tick(), interval);
    this.timer.unref();
  }
  tick() {
    if (this.closed || !this.last?.automatic || this.state === 'paused' || !this.status().pending)
      return;
    if (this.job) return this.job;
    this.state = 'publishing';
    this.job = publish(this.store, this.last, true)
      .then((next) => {
        save(this.store, next);
        this.last = next;
        this.state = 'ready';
        this.failure = undefined;
      })
      .catch((error) => {
        this.failure = error.code ?? 'GIT_SYNC_FAILED';
        this.state = ['GIT_SYNC_FAILED', 'SNAPSHOT_PENDING', 'SNAPSHOT_CHANGED'].includes(
          this.failure!,
        )
          ? 'retrying'
          : 'paused';
      })
      .finally(() => {
        this.job = undefined;
      });
    return this.job;
  }
  async stop() {
    this.closed = true;
    clearInterval(this.timer);
    await this.job;
  }
}
