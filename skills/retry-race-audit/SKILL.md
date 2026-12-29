---
name: retry-race-audit
description: Assume every request, webhook and job runs twice and concurrently; find writes that duplicate, overwrite or lose data, outline failing tests first, prefer database constraints and rank by damage. Read-only audit first.
---

# Retries and races

Use the prompt below as a read-only audit. Outline the failing test for each
finding before proposing a fix, and rank by damage rather than likelihood.

## Prompt

```
Assume every request, webhook and job runs twice, and that two copies run at the same moment.

Find every write that would duplicate, overwrite or lose data. Outline the failing test for each before proposing a fix. Prefer database constraints over checks in app code. Rank by damage, not by likelihood.
```

## Guardrails

- Read-only first; verify every finding has a concrete interleaving.
- Prefer unique constraints, transactions and idempotency keys over app-only
  checks.
- Include the failing test idea for each item.
