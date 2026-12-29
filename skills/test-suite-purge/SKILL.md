---
name: test-suite-purge
description: Baseline test time and CI flakiness, find which tests actually caught real bugs, then mark the rest keep, trim or delete and deliver one PR with before/after numbers. Use when tests are slow, flaky, redundant, or the user asks for a test purge.
---

# Remove flaky or redundant tests

Use the prompt below. Establish the baseline first, protect the tests that
caught real regressions, and deliver a single PR with before/after numbers.

## Prompt

```
The tests in this repo are slow, flaky and full of junk. I want a purge. I bet half of them could go and nobody would notice.

Get a baseline first: total test time, CI wall time and how often CI fails for no good reason. Run the full suite 10 times to catch the flakes.

After that, I want you to hunt through all the CI failures we've had in real PRs and my own agent use locally over the last 30 days. Find tests that actually caught mistakes or prevented regressions. Flag those as "good tests"

Then use a workflow with a swarm of small, cheap agents to mark remaining tests as keep, trim or delete. Delete tests that can't fail, repeat what the types already prove, test the framework instead of our code or check that a removed feature is still gone (yes those really exist).

Don't come back until you have one PR with before and after numbers. If CI wall time didn't drop, find out what's holding it up and fix that too.
```

## Guardrails

- Keep every test that caught a real bug or protects a documented contract.
- Bound suite runs with timeouts and do not run several full suites at once.
- Report the exact baseline and new timings.
