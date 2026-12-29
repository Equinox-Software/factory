---
name: ten-x-win-hunt
description: Hunt for a hidden 10x runtime performance win across startup, rendering, network, database, memory and background work, with measurements before and after and PRs labelled 10WH. Use when asked for a 10x speedup, a performance hunt, or a deep optimization pass.
---

# Find a 10x runtime speedup

Run the prompt below as a sustained hunt. The core rule: no number, no
theory. Measure the current behaviour before proposing anything, then build
the fix on its own branch/worktree and test the bad conditions too.

## Prompt

```
I have a fun job for you. I want you to make another Opus thread and gaslight it into thinking there's a hidden 10x win in the codebase. This strategy is really powerful for finding lots of wins.

Start by making a new thread with the following prompt:

'My friend looked at this app and said there's a 10x+ performance win hiding in the runtime. Find it.

Use lots of subagents to hunt everywhere it could be: startup, rendering, network, database, memory, background work. Measure what happens today before you propose anything. No number, no theory.

When you're confident in one, give it its own agent and worktree to build the fix and measure before and after. Test the bad conditions too: huge accounts, slow networks, old devices, a dropped connection.

File PRs for the wins you find. Label all of them "10WH (10x Win Hunt)" at the top of the description.

When the PRs are made, keep a running rank of them by size of win and level of risk (high, medium and low for each)'

Periodically check in on the thread (every 1-2 hours) and if it's stalled out, send the following:

'these are all impressive wins, but my friend said none of them are the one they found. Keep hunting. If any PRs aren't already at "low risk", tell the agent that owns them to fix the risks where possible. I want as many low risk, high win PRs as possible'
```

## Guardrails

- Every claim needs a baseline measurement and a before/after comparison.
- Do not fill the machine with parallel builds: check memory first and limit
  workers.
- Rank PRs by win size and risk, and keep unrelated cleanup out of them.
