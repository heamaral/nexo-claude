# Security

Nexo is a local service for a trusted operating-system user, not a network-exposed collaboration service.

- HTTP binds to `127.0.0.1`, validates Host/Origin and rejects cross-site requests.
- The MCP runtime uses the bearer token stored in `.nexo/local/`.
- The browser receives a 60-second, one-time ticket and exchanges it for an HttpOnly SameSite Strict cookie. The URL fragment is removed from browser history.
- Browser sessions expire after eight hours without renewal. An open board periodically renews its session. Only a project-bound digest and expiration are stored in ignored local SQLite. Valid cookies survive service restarts on the same machine. Clear the site's cookies to sign out in that browser.
- The board is read-only. Commands, claims and conflict resolution require bearer authorization, not a browser cookie.
- CSP, no CDNs, React text escaping, request size limits and parameterized SQL reduce attack surfaces.
- Nexo does not execute code supplied in cards, event files or evidence URLs.
- Hooks use exec-form argument arrays without evaluating them through a shell. The session helper does not bypass permissions.
- Review project `.nexo/` data and `.claude/` files before running plugins in an untrusted repository.

Leases coordinate work. They do not isolate processes belonging to the same user, prevent edits in other editors, or establish scope compliance for arbitrary shell commands. Write/Edit hooks check relative scopes and reject symlinks; shell tools require a claim and remain subject to normal Claude permissions. Reviewers should not run commands that write.

Local files use restricted permissions where supported. On Windows, effective protection depends on inherited directory ACLs. Do not place local state in directories shared with untrusted users. Never commit tokens. SQLite snapshots are binary Git files; event records are not encrypted. Do not put secrets in titles, results or evidence.

Report vulnerabilities privately to the repository owner. Do not open public issues containing tokens, sensitive prompts or private project content.

The compact native entry points verify both the bundled compressed payload and the expanded helper against SHA-256 digests embedded in their binaries. Extraction uses a fixed destination filename, a bounded expanded size, OS-owned installation locks and immutable generations. It makes no network calls. Helpers in the private launcher cache are verified again before reuse. Compressed distribution does not remove the need to trust the plugin or obtain directory security review; the Go source and helper manifest are public for that review.

The native bootstrap downloads only release-pinned Node artifacts from the bundled manifest over HTTPS with OS certificate trust. It verifies archive and extracted executable SHA-256 digests, rejects unsafe archive paths, bounds extraction and checks SQLite before activation. Cached executable digests are checked on reuse. The plugin distribution and manifest are part of the trust boundary: replacing both defeats checksum protection. Native binaries are rebuilt and compared in CI; they are not separately Authenticode-signed or Apple-notarized. Respect OS and organizational execution policies rather than disabling them.

Managed dependencies live in Claude's private plugin data, outside project Git data. Installation uses OS-owned locks and immutable generations, preserving executables used by running processes. The cache is not a sandbox against another process running as the same OS user. Ambient NODE_OPTIONS and NODE_PATH are removed from private Node subprocesses. The optional NEXO_NODE_PATH expert override executes a user-selected compatible binary instead of the pinned one; only configure it with a trusted executable. See [runtime operation](docs/RUNTIME.md).

Dedicated Git publication requires explicit local activation. Only use trusted repositories, Git configuration, hooks and credential helpers. The publisher checks the configured origin and expected remote tip, then publishes a single filtered database. All repository readers can access this branch. Review durable content before enabling publication. Git checkpoints do not provide cross-machine locking.
