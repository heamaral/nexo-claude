# Architecture and operation

## Data ownership

A project is the nearest directory containing `.nexo/project.json`. Explicit initialization uses the current Git root, or the current directory outside Git. Discovery selects the closest manifest, allowing existing nested projects. To create an independent board inside a monorepo, use MCP init with `directoryMode=directory` or CLI `init --here` in the desired package.

The installed plugin contains no project data. Its bundled runtime can be updated without moving the database. `.nexo/local/` belongs to the machine and must never enter Git. Clones and worktrees do not inherit active agents. `project.json` has a versioned schema and project capacity settings; configuration is reviewed in Git and the running service reconciles changes.

## Path of a change

1. MCP forwards a command to the single service for the directory using a local bearer token.
2. The service validates the schema, expected version, conflict-free history, hierarchy, dependencies, completion, evidence and lease.
3. A SQLite transaction records the new state and an outbox event. Constraints and `BEGIN IMMEDIATE` serialize claims.
4. In SQLite history mode, the transaction commits the event, entity and generation together. The command returns without waiting for a portable snapshot. Legacy projects also export an event file via the outbox.
5. SSE notifies browser clients. The browser applies durable entity deltas and separate presence updates; it fetches complete state on initialization, history reset or an instance change.
6. A queue rebuilds the distributable SQLite in a separate file, closes and validates it, then renames it over `project.sqlite`. Durable changes debounce for 500 ms with a 5-second maximum initial wait. Heartbeats and releases do not create snapshots. Explicit `snapshot` waits through the generation visible at invocation. File replacement failures have bounded asynchronous retries and automatic recovery; they do not make the live database unhealthy. See [concurrency details](CONCURRENCY.md).

Runtime rows are not copied. The snapshot has empty agent tables for consistent inspection, but no leases, tokens or PIDs. Live SQLite in `local/` uses WAL and `synchronous=FULL`. WAL files are never committed.

## Git, causality and recovery

Every event has a UUID, project ID, schema, idempotent command, causal parents and SHA-256 envelope hash. The hash detects accidental changes; it is not a cryptographic author signature. Parents form a DAG. Topological replay with UUID tie-breaking is deterministic. Concurrent updates to the same version produce an explicit conflict; the losing change is not silently applied.

## SQLite history

New projects use `history: "sqlite-v1"` in `.nexo/project.json`. Track the manifest, project rules and `project.sqlite`. The snapshot contains the event ledger and conflict acknowledgments. The coordinator rebuilds projections from validated events on a fresh checkout. A generation saved in the same WAL transaction tracks work that still needs publication. An external replacement blocks further durable writes until the coordinator restarts. Stop the coordinator before switching branches. Git and a filesystem rename cannot participate in one SQLite transaction.

### Upgrade a legacy checkout

In Claude Code use /nexo:migrate after upgrading all writers and finishing active assignments. It stops an idle board. Both migration entry points verify a recovery copy before switching formats. To restore, copy project.json and project.sqlite from the reported backup's .nexo/ into the .nexo/ of an isolated clean checkout with no local database and verify its history. Keep an independent backup on another device.

For manual maintenance, upgrade all writers first. Finish active leases, run `snapshot`, back up or commit the legacy history and stop the coordinator. Run the installed `bootstrap/nexo` launcher (`nexo.exe` on Windows) with the following arguments from the project root.

```text
stop
migrate-history
doctor
```

Migration takes the writer lock, reads the existing history, writes and verifies the snapshot, then switches the manifest and removes only verified event files and matching resolutions. It can be rerun after interruption. Review and commit the manifest, binary and deletions together. Keep the backup until a fresh checkout restores successfully. Older clients reject the new manifest. Use a separate checkout for older branches. Existing custom Claude rules are preserved. Update any rule requiring a new delivery for every request.

### Combine two SQLite histories

Keep both closed files. Use a clean isolated checkout with one version as `.nexo/project.sqlite`. With its service stopped, run `merge-history --from <other.sqlite>`. Both snapshots must belong to the same project. The command validates hashes and parent links, unions event IDs and replays their causal order. It reports conflicting events. Review them before `resolve <event-id>`, reapply the desired change with a new command and run `snapshot`. Never resolve the binary by blindly choosing a side.

If a different snapshot replaced the local published file while unpublished work was pending, startup reports `HISTORY_DIVERGED`. Back up both the closed file and stopped local directory before explicitly combining them with `merge-history --from .nexo/project.sqlite`. To keep separate branch histories, restore the previous snapshot first and publish the pending branch separately.

## Dedicated Git checkpoints

This is optional. Use one coordinator with registered worktrees for live work on a single machine. For backups across machines, designate one publisher. All readers of the origin repository can read card history, evidence and commit metadata. Review that audience before enabling. Branches share repository permissions.

Use the installed launcher in the project root. Set up Git author identity and noninteractive authentication for a trusted `origin` with a single matching push and fetch URL. Use Git 2.29 or newer. Back up the existing history. Finish all leases and run `stop` before maintenance commands. Upgrade legacy projects with `migrate-history` first.

- `sync enable` immediately publishes a closed, filtered SQLite checkpoint to `origin/nexo/state`. It changes `project.json` to `sqlite-branch-v1`, keeps the portable copy under ignored `.nexo/local/` and removes the verified old `.nexo/project.sqlite` after successful publication. Review and commit the manifest and deletion on the code branch. Propagate this configuration to participating branches. Keep normal project rules in Git. One Nexo project per dedicated branch is supported.
- On a fresh checkout with this manifest, run `sync pull` before starting. It validates the project ID and event history, then merges with any local events. A clone does not become a publisher. Run `sync enable` only when this checkout should publish. The permission is recorded in private Git metadata and pinned to the remote.
- `sync status` and the board's Runtime health panel show publisher status. While the coordinator runs, it checks for pending publication every five minutes. It skips unchanged generations. After a network outage it retries on the next interval. Pending local work survives a restart. Use `stop` then `sync push` for an immediate checkpoint before changing machines.
- A changed remote tip pauses publishing. Run `stop` and `sync pull` to combine validated histories. Inspect conflicts with `doctor` and resolve them explicitly before publishing. Each push compares the expected remote tip and commits directly on top of it. A racing update is rejected. Nexo does not switch branches or stage code.
- `sync disable` removes automatic publication permission locally. This preserves both histories and leaves dedicated storage in place. To resume after disabling, review origin, pull and enable again.

Only the portable `project.sqlite` enters the dedicated branch. No remote access is required for ordinary local work. Live reservations, local metrics and browser authentication stay on the coordinator. Checkpoints are limited to 96 MiB and subject to remote limits. Retain independent backups. Cross-machine leases and automatic distributed conflict resolution are outside this mode.

## Legacy JSON history

After a merge, retain the union of events from both branches. Missing parents block import. Never remove one event while retaining its descendants. A checkout of an earlier branch must remove the complete causal tail absent from that branch. The service rebuilds the projection from present files and invalidates leases because their work basis may have changed.

Recovery procedure:

1. Preserve a copy of `.nexo/`; resolve conflicting or missing JSON files in Git.
2. Run `/nexo:doctor` or `<plugin>/bootstrap/nexo doctor --project <root>` (`nexo.exe` on Windows). The launcher manages Node; see [runtime setup](RUNTIME.md) for cache selection outside Claude.
3. Review version conflicts and resulting state. `resolve <event-id>` explicitly acknowledges a losing event in `resolutions.json`.
4. Reapply the desired intent as a new command using the current version. Acknowledging a loser does not apply its content.
5. Run `snapshot`; commit the events, resolutions and reconstructed SQLite together.

If only the binary snapshot conflicts, replace it with the reconstructed snapshot. Do not delete `events/` or `.nexo/local/` during an active session. Without the local outbox, unacknowledged work may not have been exported.

## Service and worktrees

The service binds to `127.0.0.1` on an available port. The registry records its PID, random instance ID, directory and token. Clients check identity through health requests. Startup uses a mutex and a detached process with a hidden window on Windows. Each Store holds a separate lifetime writer mutex, including when `serve` is started directly. Mutexes use SQLite locks in persistent, Git-ignored files. Process death releases ownership; no timeout supersedes a live owner. Never remove these files. Upgrades use authenticated graceful shutdown for that directory, without downgrades or PID-based termination. The service stays available after a Claude session to keep the board open.

By default each checkout has its own service and branch view, keeping plans from different branches separate. For teams working in other worktrees on the same delivery through **one coordinator board**, set `NEXO_PROJECT_ROOT=<coordinator-checkout>` and `NEXO_WORKSPACE=<team-worktree>` in the Claude process. The `run` helper does this. The coordinator receives events; the team writes in its worktree. Commit integration remains explicit.

Never use Claude's internal `~/.claude/teams` directory as Nexo storage. Claude sessions and agents supply identities/context; MCP and leases provide board coordination state. Stopping an agent ends its association but does not establish successful implementation.

## Release limits

SQLite has one writer and local queries with FTS5 search. SQLite event history and complete replay favor auditability and recovery. The board fetches complete state and paginates list rendering; it has no complete virtualization or distributed service. Measure replay latency and snapshot size before adopting tens of thousands of events. No large-project SLO has been validated.

There is no live network replication, team authentication, vector search, major-schema migration engine, account-wide Anthropic budget control or filesystem sandbox. Unknown schema versions are rejected instead of destructively migrated. These capabilities need separate implementation and validation for concrete requirements.
