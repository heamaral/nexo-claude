# Changelog

## 1.1.0-rc.4 - 2026-12-18

- Add /nexo:help, /nexo:migrate, /nexo:sync, /nexo:snapshot and /nexo:stop.
- Save and verify a portable local recovery copy before migrating legacy history. Refuse maintenance while assignments are active. Stopping an offline board no longer starts it.
- Default /nexo:sync to local status. Use an explicit action to manage Git checkpoints.

## 1.1.0-rc.3 - 2026-12-17

- Add /nexo:version and the native version command to show the loaded plugin version and verified board server version or offline. The probe does not start the board, initialize a project or fetch updates.

## 1.1.0-rc.2 - 2026-12-17

- Store event history and conflict resolutions inside the portable SQLite snapshot for new projects. Existing JSON projects can use offline migration. See [recovery and merge instructions](docs/ARCHITECTURE.md#sqlite-history).
- Add optional Git checkpoints on `nexo/state` with a per-checkout publisher, offline recovery and explicit reconciliation after divergence.
- Build snapshots in a worker using a consistent read transaction. Avoid repeated scans, index child and delivery lookups and restrict durable updates to affected entities.
- Reuse the board port when available, renew active browser sessions and reconnect after service restarts. Keep authentication digests local.
- Reserve scoped, temporary work without creating deliveries or cards. Projects can disable quick work.
- Return concise MCP command receipts, post-claim task versions and smaller task queries. Request full responses explicitly when needed.

## 1.1.0-rc.1 - 2026-11-18

- Add focused, paginated, byte-budgeted task/delivery/search/recovery queries and explicit full exports.
- Reuse identical live claims, return compact heartbeats and keep Stop ownership until confirmed cleanup or bounded expiry.
- Project large hook JSON as metadata streams in native and JavaScript entry points; handle post-tool failures without retroactive write denials.
- Add waiting reasons, resume checkpoints, source identities/aliases and execution attempts with explicit sanitized history export.
- Add transactional batch preview/apply, resumable import IDs and read-only normalized manifest reconciliation.
- Enforce explicit resource capacities, user reservations and registered worktree ownership; provide an advisory ready queue.
- Add trusted configured checks, exact integrated commit/artifact verification and local run attestations; distinguish research evidence from implementation proof.
- Add opt-in local usage and response metrics, labeled provider/estimate aggregates and explicit measurement clearing.
- Apply board card deltas separately from presence, preserve graph topology layout and display waits, attempts and runtime diagnostics.
- Include readable application/native sources and a reviewer guide. Publisher verification and human directory approval remain external requirements.

## 1.0.0-rc.7 - 2026-11-05

- Fit every distributed file within the directory's hard size limit using small native loaders and integrity-checked compressed helpers.
- Preserve automatic private runtime setup, offline reuse and cross-platform native launchers.

Earlier prerelease notes are available in the repository's GitHub releases.
