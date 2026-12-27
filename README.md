# Nexo

**See how parallel agent work connects to the delivery.**

Nexo is a local Claude Code plugin with a live browser board for deliveries, hierarchical tasks, dependencies, teams and active agents. Plans and history belong to your project. Agent ownership is coordinated through expiring leases in SQLite.

[Install](#get-started) · [How it works](#from-a-delivery-to-the-agents-working-on-it) · [Concurrency and recovery](docs/CONCURRENCY.md) · [Focused coordination](docs/COORDINATION.md) · [Validation](docs/VALIDATION.md) · [Code signing policy](#code-signing-policy) · [MIT license](LICENSE)

![Example delivery dependency graph in dark mode](docs/screenshots/en/graph-dark.png)

_Screenshots use example project data. The interface, instructions and project scaffolding use English. Agents respond in your language._

## From a delivery to the agents working on it

Running several agents creates a coordination problem: what are they building together, who owns each task, and what must finish before the next task can start?

Nexo makes those relationships explicit:

```text
Project
└── Delivery: password recovery
    ├── Task: recovery API
    │   ├── Subtask: single-use tokens
    │   └── Subtask: recovery email
    ├── Task: reset form
    └── Task: integrate and validate
        depends on the API and reset form

Teams and agents are attached to the delivery's tasks.
```

**Hierarchy describes what belongs together. Dependencies describe what must happen first.** They are stored separately and have separate graph views. A parent card summarizes its subtasks; the dependency view shows branching and joining execution paths without repeating each prerequisite card.

Each delivery has its own board, teams and graph. Completing one delivery preserves its result; a later request can create another delivery linked to the previous one.

## New in 1.1

Focused, budgeted task context replaces repeated full-board reads. Claims are idempotent for the same execution. Project policies can declare resource capacities, explicit worktree registration, waiting reasons, checkpoints and trusted commit-bound checks. The board receives presence updates separately from card deltas and shows attempt history and operational diagnostics. Optional usage measurements remain local and distinguish provider counts from estimates. See the [coordination guide](docs/COORDINATION.md) for configuration and migration.

## What you can see and coordinate

| Capability                                           | What it helps you understand                                                       |
| ---------------------------------------------------- | ---------------------------------------------------------------------------------- |
| Hierarchical cards and leaf-based progress           | How individual tasks contribute to a larger result without double-counting parents |
| Dependency graph and explicit blockers               | Which work can proceed and which work is waiting                                   |
| Teams, active agents and current activities          | Who is working on each card and where work is happening in parallel                |
| Configurable columns and validation stages           | How the workflow fits this delivery rather than a fixed universal template         |
| Task, delivery and workflow modals                   | Criteria, evidence, results and relationships without leaving the board            |
| Live updates, dark/light themes, zoom and fullscreen | A navigable view of the project as work changes                                    |

The intended benefit is less manual reconstruction of status from separate conversations. **There is no measured claim of token savings, faster delivery or improved model accuracy.** The validation report separates local measurements from untested scale assumptions.

![Example delivery teams in dark mode](docs/screenshots/en/board-dark.png)

<details>
<summary>More English screenshots: light theme and mobile</summary>

![Example delivery teams in light mode](docs/screenshots/en/board-light.png)

![Example dependency graph in light mode](docs/screenshots/en/graph-light.png)

![Example mobile board](docs/screenshots/en/board-mobile.png)

</details>

## Get started

**Windows security notice for 1.1.0-rc.4**

We submitted the affected Windows components to Microsoft for review after Defender reported a detection. Keep quarantined files isolated and leave Windows security protections enabled.

Requirements: **Claude Code 2.1.316 or later**, Git, and Windows, macOS or glibc Linux (x64 or ARM64). **No Node installation or configuration is required.** Nexo automatically prepares its private, verified Node runtime on first use. Internet access is needed for that first download; subsequent starts reuse the verified cache offline. The browser assets are bundled.

In Claude Code:

```text
/plugin marketplace add heamaral/nexo-claude
/plugin install nexo@nexo-marketplace
```

Then, from a project directory:

```text
/nexo:version
/nexo:init
/nexo:plan Implement password recovery with tests and review
/board
```

Use /nexo:help for the command list. /nexo:snapshot saves the current generation and /nexo:stop flushes and stops an idle board. /nexo:sync defaults to local status. See [dedicated Git checkpoints](docs/ARCHITECTURE.md#dedicated-git-checkpoints) before enabling remote publication.

For legacy projects, upgrade all writers, finish active assignments and run /nexo:migrate. The command stops an idle board and verifies a portable recovery copy under .nexo/local/migration-*/.nexo/ before removing verified JSON events. Review the manifest, snapshot and deletions together.

Use /nexo:version to compare the loaded plugin with the live board server. An absent or unverified server appears as offline. The check only reads local metadata and probes loopback. It works before project initialization.

`/nexo:board` always provides the namespaced command. Initialization creates `/board` as a project alias without overwriting an existing command. This is a **Claude Code plugin**, not a general Claude Desktop chat extension.

For a local checkout:

```sh
claude --plugin-dir ./plugins/nexo
```

To update an existing user-scoped installation:

```sh
claude plugin marketplace update nexo-marketplace
claude plugin update nexo@nexo-marketplace --scope user
```

Use the installation's actual scope if it is `project` or `local`. Run `/reload-plugins` in the relevant Claude sessions and reopen `/board`.

Nexo manages its own runtime without changing global Node, PATH or project dependencies. Earlier `node_path` settings are no longer required. See [managed runtime and offline setup](docs/RUNTIME.md) for platforms, proxies, diagnostics and the optional expert override.

### Uninstall

For a user installation, close the affected Claude Code sessions and run the following command in a terminal. Use the original scope (`project` or `local`) for a project installation.

```sh
claude plugin uninstall nexo@nexo-marketplace --scope user
```

If you also want to remove the marketplace, run `claude plugin marketplace remove nexo-marketplace --scope user` with the matching scope. Restart Claude Code. Uninstalling the plugin leaves project history in `.nexo/` and any published Git history in place. Back up project data before cleanup. Review the generated `.claude/commands/board.md` and `.claude/rules/nexo.md` files before removing them so you preserve any local changes.

## Coordination backed by state

Questions and status checks need no new records. Reuse open cards for related work. For a single minor edit or shell inspection, `quick` reserves narrow scopes without creating a task. Set `quickWork` to `false` in `.nexo/coordination.json` for projects requiring a card for every write or shell invocation.

The planner organizes deliveries, task hierarchy, dependencies and teams. Workers and reviewers claim tasks with explicit identities and scopes, renew their leases during work, and release them when finished. Nexo records ownership; an agent response alone does not establish completion.

- One active executor per task, with explicit collaborators and reviewers.
- Expiring leases, fencing and overlapping write-scope checks.
- Expected entity versions and idempotent command IDs to reject accidental overwrites.
- Cycle, dependency, blocker, evidence and accepted-delivery checks.
- One writer per directory, with crash-released ownership locks.
- A separate snapshot publisher with bounded asynchronous retries; a sharing violation does not stop agent heartbeats.

These are application-level checks. **They do not sandbox shell commands or prove that an implementation is correct.** A recorded commit is evidence to review, not proof that a feature works. See [security boundaries](SECURITY.md).

Use separate worktrees for parallel teams writing code. To coordinate several worktrees through one board, set `NEXO_PROJECT_ROOT` to the coordinator checkout and `NEXO_WORKSPACE` to the team's worktree. The CLI `run` helper acquires a lease before launching an independent Claude session; see [architecture and operation](docs/ARCHITECTURE.md).

Nexo teams are logical coordination groups. They do not enable experimental Claude Agent Teams or change the Claude client's own concurrency limits.

## Project-owned data

```text
your-project/
├── .claude/
│   ├── commands/board.md
│   └── rules/nexo.md
└── .nexo/
    ├── project.json       # Project identity and capacity settings
    ├── project.sqlite     # Closed, tracked snapshot without runtime credentials
    └── local/             # Git-ignored live SQLite, leases, tokens and logs
```

New projects keep immutable events and conflict acknowledgments in `project.sqlite`. Existing projects keep their existing format until [offline migration](docs/ARCHITECTURE.md#sqlite-history). Run `snapshot` before committing durable Nexo data. SQLite binaries cannot be semantically merged by Git; event history supports reconstruction and explicit conflict handling. Never commit `.nexo/local/` or put secrets in cards and evidence.

For projects with several code branches, [optional Git checkpoints](docs/ARCHITECTURE.md#dedicated-git-checkpoints) keep the database on `origin/nexo/state`. Publishing requires explicit activation on each coordinator. Code branches retain project identity and rules. Choose one publisher and review the remote audience first.

The board service binds to `127.0.0.1`. The browser is an authenticated, read-only view; updates flow through MCP. Nexo does not require a hosted Nexo service. Claude itself remains subject to the services and settings you use.

## Code signing policy

**Windows releases through 1.1.0-rc.4 are unsigned.** We are evaluating the SignPath Foundation program for future releases. No Nexo release has been signed by the Foundation.

[Henrique Barcellos (@heamaral)](https://github.com/heamaral) maintains Nexo with support from Q9 Tecnologia. He is the author and committer, reviews contributions from other developers and is responsible for approving signing requests. There is currently one maintainer.

For future releases under the program, we will require multi-factor authentication for GitHub and SignPath, review of external contributions, a verifiable build from the public repository using GitHub Actions and manual approval for each signing request. The scope covers only the Windows dispatcher, platform launchers and helpers built from [Nexo's Go source](bootstrap/). Third-party software, including Node.js and Claude Code, is outside this scope.

If approved, releases signed through the program will carry this attribution.

> Free code signing provided by [SignPath.io](https://signpath.io/), certificate by [SignPath Foundation](https://signpath.org/)

See [Nexo's privacy policy](PRIVACY.md) for local storage, the first Node.js download and optional Git publication. The relevant service policies are [Anthropic](https://www.anthropic.com/legal/privacy), [GitHub](https://docs.github.com/en/site-policy/privacy-policies/github-general-privacy-statement) and the [OpenJS Foundation](https://openjsf.org/privacy). Report concerns through the [security policy](SECURITY.md).

## Release status and validation

**Release candidate, not a stable production guarantee.** The core suite covers ownership, leases, recovery, event conflicts, snapshots and HTTP/MCP behavior on Windows, Linux and macOS. Browser scenarios cover live updates, graphs, themes, modals and responsive layouts. A Windows test reproduces a real file-sharing violation during snapshot replacement.

See [validation evidence](docs/VALIDATION.md) and [remaining stable-release criteria](docs/RELEASE.md). A full implementation pilot, clean-machine recovery and large-project SLO validation remain outstanding. A worker builds snapshots. Cold history replay still runs at startup. There is no distributed scheduler or network multiuser service.

## Development

Contributors need Node 24.22.x, pnpm 11.25.0 and Go 1.27.3 to rebuild the native launchers. Plugin users need none of these development tools.

```sh
corepack pnpm install --frozen-lockfile
pnpm build:bootstrap
pnpm check
pnpm test:browser
pnpm test:runtime
pnpm validate:plugin
```

Source lives in `src/`; the bundled marketplace runtime lives in `plugins/nexo/runtime/`. [API](docs/API.md), [language policy](docs/LANGUAGE.md), and [concurrency and recovery](docs/CONCURRENCY.md) describe the current implementation. The documentation and example screenshots use English.

## License

Nexo is licensed under [MIT](LICENSE). Bundled dependencies retain their original licenses; see [JavaScript notices](THIRD_PARTY_NOTICES.md) and [native launcher notices](plugins/nexo/bootstrap/THIRD_PARTY_NOTICES.md). The private Node runtime includes its own license.
