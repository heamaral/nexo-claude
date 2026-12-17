---
name: version
description: Show the loaded Nexo plugin version and the running board server version.
disable-model-invocation: true
---

Call only `mcp__plugin_nexo_nexo__version` with an empty object. Return its two lines verbatim in a code block.
If the tool is unavailable, report that the current session cannot read Nexo versions. Do not start, update or initialize anything, run shell commands, or infer versions from files.
