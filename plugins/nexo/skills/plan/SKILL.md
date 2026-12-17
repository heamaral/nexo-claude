---
name: plan
description: Plan or execute a delivery with hierarchical cards, dependencies, gates and coordinated agents.
argument-hint: '<desired outcome>'
---

Requested outcome: $ARGUMENTS

1. A new chat is not a new delivery. Answer questions, inspect files with read tools and report status without creating records. Reuse a related open card first. For an isolated minor edit or shell inspection use quick with narrow scopes and release it when done. Never use quick to bypass tracked work, blockers, evidence, gates, delegation or an explicit tracking request. If quick is disabled, follow the project policy. Create a task only for work needing independent ownership, verification or follow-up. Create a delivery only for a separately acceptable outcome. Preserve accepted history. For tracked work, query only relevant records. Initialize only if requested.
2. Delegate planning to `nexo:planner` with the goal, limits and context IDs. Record the plan via MCP before execution. If delegation is unavailable, explicitly assume the planner role and follow its rules.
3. Accepted deliveries are immutable. Only new outcomes create deliveries, optionally linked by `revisionOf`. Continue open deliveries with existing IDs and versions.
4. Decompose outcomes through hierarchy; order execution through dependencies. Define measurable criteria and project-specific gates. Adapt workflow columns to context.
5. Teams belong to deliveries. Use independent sessions and worktrees for simultaneous writing teams. Delegate to `nexo:worker` and `nexo:reviewer` with taskId, teamId, parentAgentId, scopes and criteria. Each agent claims its card with its own native hook identity.
6. Respect project/team capacity and write conflicts. Never bypass permissions or silently enable experimental features. Nexo does not remove native Claude limits, including one native team per session.
7. Write and shell hooks renew leases. Release explicitly after work. Heartbeat before TTL during long work without tools. SubagentStop does not complete a card. Record result/evidence using `command` with leaseToken before release.
8. Integrate and test the same commit; record its real SHA in gate evidence. Accept only with all cards complete and agents released. Report actual results and pending work.
9. Snapshot before committing history. Never edit SQLite, events or Claude internal tables manually.

Respond in the user's language unless explicitly asked otherwise. Preserve the language of existing project content; use the project's established language or the user's explicit preference for new records. Never translate stable IDs, schema keys, paths or code merely to match these English instructions.
