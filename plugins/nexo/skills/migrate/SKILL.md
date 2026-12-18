---
name: migrate
description: Migrate legacy JSON events to SQLite with a verified local recovery copy.
disable-model-invocation: true
---

Call mcp__plugin_nexo_nexo__maintenance once with action "migrate". This stops an idle coordinator, verifies the snapshot and recovery copy, then removes verified legacy events. Report the project history format, counts and backup path, or that migration already ran. Tell the user to review project.json, project.sqlite and event deletions together and keep .nexo/local/ private. Never delete files manually, release other agents, push, or enable sync. If blocked, report why and how to retry after all writers are updated and idle.
