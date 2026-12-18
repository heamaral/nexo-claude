---
name: help
description: List Nexo commands and explain when to use them.
disable-model-invocation: true
---

Show the following compact command reference in the user's language. Use no tools and do not perform any action.

- /nexo:init initializes the current project.
- /nexo:plan <outcome> plans and coordinates a delivery.
- /nexo:board opens the local browser board.
- /nexo:status summarizes current work.
- /nexo:version checks plugin and running board versions.
- /nexo:doctor diagnoses project health.
- /nexo:snapshot saves a closed SQLite snapshot.
- /nexo:stop saves and stops an idle board.
- /nexo:migrate migrates old JSON history with a verified local backup. Upgrade all writers and finish active assignments first.
- /nexo:sync [status|enable|push|pull|disable] defaults to local status. Enable publishes history to origin/nexo/state for repository readers. Changes stop an idle board.
- /nexo:help displays this list.
