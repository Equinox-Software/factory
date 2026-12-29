---
name: agent-history-retention
description: Audit the code-agent configs on a machine (Claude Code, Codex, Antigravity, OpenCode and similar) and make sure every agent preserves its conversation history for at least six months. Use when asked to keep agent history longer, check history retention, or clean up agent configuration across machines.
---

# Keep six months of agent history

Apply the prompt below to the agent configuration files on the target
machines. Make backups before editing, keep secrets out of the report, and
verify each config parses after the change.

## Prompt

```
Go through all the agent configs on all my machines for the code agents I use, such as Claude Code, Codex, Antigravity etc. Make sure they all preserve history for at least 6 months.
```

## Notes

- On this host the relevant locations include `~/.config/opencode`, `~/.t3`,
  `~/.claude` and any Codex or Antigravity config directories.
- Never print tokens or credentials from those files; report only the
  retention setting changed and the file path.
- If an agent has no retention knob, say so explicitly and list the closest
  option instead of inventing one.
