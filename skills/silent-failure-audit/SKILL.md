---
name: silent-failure-audit
description: For a project's 10 most important user flows, list every way they can fail silently (no error, alert or log), reproduce each in local or staging, and propose the one alert that would have caught it. Read-only audit first.
---

# Silent failures

Use the prompt below as a read-only audit. For each flow, actually reproduce
the failure locally or in staging and report what currently fires (nothing,
if silent), then name the single alert that would catch it.

## Prompt

```
Take our 10 most important user flows. For each, list the ways it can fail without an error, alert or log we'd notice.

Show how to reproduce each failure in local or staging and what currently fires. If nothing does, propose the one alert that would have caught it.
```

## Guardrails

- Read-only first; reproduce failures with the real code and report the
  observed output/log.
- Focus on the top user flows, not every theoretical error.
- Propose one high-signal alert per silent failure.
