---
name: deploy-safety-audit
description: Review the last 20 migrations and API changes assuming old and new code run side by side for an hour and then roll back; check locks, dropped/renamed columns, queued old payloads and old clients, and list patterns for a CI check. Read-only audit first.
---

# Deploy safety

Use the prompt below as a read-only audit of recent schema and API changes.
List each breakage pattern with the concrete example from this repository
and the CI check that should catch it.

## Prompt

```
For our last 20 migrations and API changes, assume old and new code run side by side for an hour, then we roll back.

What breaks? Check locks on big tables, dropped or renamed columns, queued jobs with the old payload, and old clients. List the patterns we should turn into a CI check.
```

## Guardrails

- Read-only first; inspect real migrations and API diffs, not hypothetical
  ones.
- Cover both deploy directions: old+new side by side and rollback.
- End with concrete CI check patterns.
