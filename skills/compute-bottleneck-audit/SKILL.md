---
name: compute-bottleneck-audit
description: Audit agent history and the codebase for places where work is bottlenecked by CPU, RAM or compute availability, then propose or open ranked PRs for the biggest wins. Use when the user says compute is slow, RAM or CPU is exhausted, asks for compute optimization, or wants COMPUTE WINS.
---

# Cut CPU and memory bottlenecks

Use the prompt below. Prefer primary evidence from agent history, traces,
benchmarks and `/proc` or cgroup limits; keep changes small and measure
before/after where possible.

## Prompt

```
Audit my history using agents in this codebase and find places where we were bottlenecked by CPU, RAM and compute availability. How can we optimize our codebase and our workflows to use less compute? Open PRs for all the wins you find, and rank them by size of win and level of risk (high, medium and low). Label them all "COMPUTE WINS" at the top of the description.
```

## Guardrails

- Bound heavy benchmarks with timeouts and check free memory first.
- Do not open PRs for guesses: each needs a concrete measured win or a clear
  reproduction of the bottleneck.
- Keep each PR focused on one win and report the before/after numbers.
