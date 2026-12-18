---
name: sync
description: Inspect or manage dedicated Git checkpoints on origin/nexo/state.
argument-hint: '[status|enable|push|pull|disable]'
disable-model-invocation: true
---

Action: $ARGUMENTS

Use only mcp__plugin_nexo_nexo__maintenance. With no arguments use action "status". Accept exactly one literal action from this list. Reject any other input and show usage.
- status reports local checkpoint state without accessing the remote.
- enable uploads the project history and evidence immediately to origin/nexo/state and grants this checkout automatic publishing. Everyone with repository read access can see that history. Explain this audience and obtain explicit confirmation before first publication if the user has not already approved it.
- push publishes the latest checkpoint to the configured remote.
- pull imports the remote history and merges it locally. Report conflicts for review.
- disable revokes local automatic publishing and preserves both histories.

Only run the requested action. Changes stop an idle board. Report results, pending changes or conflicts concisely. On enable remind the user to review the manifest and snapshot deletion together. Never force a push, switch code branches, resolve conflicts or retry a different action automatically.
