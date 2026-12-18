---
name: stop
description: Flush pending changes and safely stop the current project board.
disable-model-invocation: true
---

Call mcp__plugin_nexo_nexo__maintenance with action "stop". Report stopped or already offline. If busy or blocked, explain the error. Do not kill processes, release leases, remove locks or call tools that restart the service.
