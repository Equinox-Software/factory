---
name: ci-speedup
description: Make CI faster and cheaper by parallelising, removing bottlenecks and evaluating faster runners, with PRs labelled CI Win showing immediate improvement, 30-day savings and risk. Use when CI is slow, costly, or the user asks to speed up the pipeline.
---

# Make CI faster and cheaper

Use the prompt below. Find measurable wins, open one focused PR per win
with clear numbers, and rank them by size and risk.

## Prompt

```
I am tired of our CI being so slow. I know we can make it at least 2x faster. Aim for 4x.

Find places to break things up and parallelize. Use the T3 Code repo on Github for inspiration, they've managed to get releases across half a dozen platforms built in under 10 minutes.

If we're still on stock Github Actions or something similarly slow, evaluate faster platforms like Blacksmith and Depot to help speed things up even further.

Open PRs for the wins you find. Label each one "CI Win" at the top of the description, and clearly state the following near the top:

1. The immediate improvement, i.e. "2m31s -> 1m54s (x% reduction)
2. Estimated time and cost savings over 30 days in the codebase (30 days: 852 hours -> 205 hours (~$85 in savings)
3. Risk associated with merging (high, medium or low)

Rank all the PRs you open in your response to me, sorted by size of win and risk (high win low risk at top). If you find enough wins, ask me for permission and I'll let you start to auto merge the low risk ones
```

## Guardrails

- Measure current CI wall time and cost before changing anything.
- Do not weaken required checks or skip tests to make the pipeline fast.
- Ask before switching paid platforms or auto-merging.
