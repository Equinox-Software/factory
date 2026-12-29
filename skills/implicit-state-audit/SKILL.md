---
name: implicit-state-audit
description: Find implicit state machines spread across booleans, nullable fields, timestamps and strings; list assumed invariants, where they are (not) enforced, reachable impossible states and the smallest change that makes them impossible. Read-only audit first.
---

# Implicit states and unwritten rules

Use the prompt below as a read-only audit. After the findings, have a second
pass try to disprove them before changing code. Prefer database constraints
or type-level guarantees over scattered checks.

## Prompt

```
Find every implicit state machine in this codebase: status spread across booleans, nullable fields, timestamps and strings. Then list the rules we assume are always true, like "an order has one successful payment".

For each, show what we intended, what the data actually allows, and where it's enforced: database, types, app code or nowhere. Show me the impossible states that are reachable, with the exact path that gets there.

Propose the smallest change that makes each bad state impossible.
```

## Guardrails

- Do not modify code during the first pass; list evidence and exact paths.
- Distinguish enforced invariants from hoped-for ones.
- Propose the smallest fix per bad state and rank by impact.
