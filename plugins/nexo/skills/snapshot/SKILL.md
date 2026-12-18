---
name: snapshot
description: Save a closed SQLite snapshot of the current project.
disable-model-invocation: true
---

Call mcp__plugin_nexo_nexo__snapshot once with an empty object. Report the published generation and any pending changes. If publication fails, report the error and advise retrying before committing. Do not run Git commands or remove history.
