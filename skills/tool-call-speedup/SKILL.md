---
name: tool-call-speedup
description: Audit agent history for slow tool calls, find where time is spent waiting, and propose or open ranked PRs for 10x speedups. Use when the user says tool calls are slow, agents spend too long waiting, or wants TOOL CALL WINS.
---

# Speed up agent tool calls

Use the prompt below. Look at traces and timing data first, then prototype
the cheapest fix and confirm the speedup with a measurement.

## Prompt

```
Audit my history using agents in this codebase and find places where tool calls were slow. How much time is spent waiting on things? What things can we speed up by 10x? Open PRs for all the wins you find, and rank them by size of win and level of risk (high, medium and low). Label them all "TOOL CALL WINS" at the top of the description.
```

## Guardrails

- Do not trade correctness or safety for speed; note the risk of each win.
- Keep each PR to one change with before/after timing.
- Stop every server or benchmark process you started.
