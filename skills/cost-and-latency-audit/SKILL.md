---
name: cost-and-latency-audit
description: Find everything in a codebase that costs money or makes users wait (extra database trips, oversized payloads, missing caches, noisy logs, useless jobs), disprove each idea before building, then ship one small PR per surviving win. Use for cost reduction, latency optimisation or trimming database trips.
---

# Cut costs and speed up the app

Use the prompt below. Have a second pass try to prove each idea wrong before
any work starts; then ship small measured PRs and stop when two fresh
rounds find nothing worth shipping.

## Prompt

```
Dig through this codebase for everything that costs us money or makes users wait: repeated database trips, queries that fetch more than they use, missing caches, huge payloads, noisy logs, jobs that run when nobody needs them. Check the providers and bills where you can, ask me asap if you're unable to find this information.

Before any work starts, have a separate agent try to prove each idea wrong. Only build the ones that survive.

Make one small PR per win. Each gets its own subagent, before and after numbers, and someone watching it until CI is green and review comments are handled.

Merge the easy wins with no downside yourself. Anything that touches billing, auth, migrations or deleting data waits for me.

When you run out of ideas, ask a fresh subagent "how else can we trim database trips?" and go again. Stop when two rounds in a row find nothing worth shipping.
```

## Guardrails

- Anything touching billing, auth, migrations or data deletion needs human
  approval.
- Each PR carries before/after numbers and rolls back cleanly.
- Do not print secret or customer data while inspecting providers or logs.
