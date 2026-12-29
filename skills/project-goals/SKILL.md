---
name: project-goals
description: Define and use the measures of success for the whole project and its subsystems. Use when planning or reviewing work, when deciding what to build next, when a task needs acceptance criteria, when reporting progress, or when the user asks "how do we know this is working", "what should we measure", "what is the goal" or "is this successful". Also use when goals are missing, vague or conflicting.
---

# Project goals

A goal without a measure is an opinion. This skill gives every project and
subsystem a small set of success measures, and makes each piece of work say
which measure it moves.

## 1. Find the goals you already have

- Read the repo's `README.md`, `AGENTS.md`, `docs/*goals*`, roadmap,
  analytics or metrics files, issue milestones and the latest release notes.
- Check what is actually tracked: dashboards, admin metrics endpoints,
  tests, benchmarks, user-facing behaviour. Existing telemetry beats a new
  spreadsheet.
- If there is no goals document yet, stay in the loop with the human: draft
  the overall goal plus one measure per subsystem, mark guesses clearly and
  ask for confirmation before adopting them as constraints.

## 2. Write the goals down

Keep one small document, for example `docs/goals.md` (or the repo's
equivalent), with two layers:

**Overall project goal** - one sentence: who it is for and what changes for
them. Then 1 to 3 success measures:

| Goal | Measure | Baseline | Target | How it is measured |
| --- | --- | --- | --- | --- |
| Example: riders trust the forecast | Rider can plan a trip without checking another app | 1 of 3 trips | 4 of 5 trips | Post-trip check or support reports |

**Subsystem goals** - one row group per real subsystem (frontend, API, data
pipeline, bot, infrastructure, docs). Each needs:
- an **outcome** measure the user feels (latency, success rate, quality),
- a **guardrail** that must not get worse (error rate, memory, privacy,
  cost, accessibility),
- a **check** the agent can run itself (test, benchmark, curl, logs or a
  documented manual step).

Prefer leading indicators (things that happen now and predict the outcome)
plus a few lagging indicators. Avoid vanity metrics that only ever go up.

## 3. Connect work to goals

- Every issue, PR and review comment names the goal it serves and, where
  it applies, the subsystem measure it should move.
- Acceptance criteria are measurable: a command, a test, a number, a
  screenshot state or a concrete user flow. "Works better" is not a
  criterion.
- For a new feature or change, state the expected effect before building.
  After building, report the evidence: test output, measured numbers,
  before/after states. If the effect is not measurable yet, say which
  instrumentation is missing.
- If a request conflicts with a goal or guardrail, point that out with the
  specific measure and offer the smallest alternative or a goal change for
  the human to decide.

## 4. Review and keep honest

- On each loop or planning pass, compare current measures with targets and
  note drift, stale baselines and missing data.
- When a subsystem repeatedly fails its measure, its next work should be
  the fix rather than a new feature.
- Once the overall goal and subsystem measures are explicit and evaluated,
  agents can propose and prioritise work on their own within them. Until
  then, confirm new goals and targets with the human.
