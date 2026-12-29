---
name: empirical-research
description: Research new asks and ideas against the project's design principles and goals, and verify claims empirically before deciding or building. Use for feature requests, "can we", "should we", "is it possible", comparing options, investigating a bug's root cause, choosing a library or approach, or any new idea that arrives from a user, an issue or another agent. Checks the repo, skills, web sources, and runs small experiments instead of guessing.
---

# Empirical research

Before building an idea, find out whether it is true, needed and consistent
with the project. The output of this skill is a short, source-backed
decision, not a pile of links.

## 1. Frame the question

Write one sentence: the ask or idea, who it helps and what outcome it should
produce. List the assumptions that must be true for it to work.

Read the project's **design principles** (`docs/design-principles.md` or
the closest equivalents) and **project goals** (`docs/goals.md`). If either
is missing, ask the human for the one or two principles or success measures
that matter for this idea instead of inventing them.

## 2. Check what already exists

- Search the repo, issues, PRs, changelog and docs for prior attempts and
  related code. Reuse existing building blocks before proposing new ones.
- List the installed or vendored skills (in this factory: `skills/` and
  `.opencode/skills`) and check whether one already covers the idea or
  contradicts it.
- Search the web for established practice, specifications, or known
  pitfalls. Cite the URL and the date for every external claim. Prefer
  primary sources over blog summaries.

## 3. Verify empirically

Turn each risky assumption into the cheapest check that can falsify it:

- **Code/behaviour:** run the function, the test, a tiny script or a
  prototype. Record the command and the result.
- **Numbers:** benchmark on this machine or measure the real dataset before
  claiming a performance, cost or quality improvement.
- **APIs/libraries:** call the real endpoint or read the actual installed
  source/version; do not trust memory for signatures or behaviour.
- **UX:** render the state or inspect the built output at realistic widths.
- **Constraints:** check memory, disk, permissions and privacy the way the
  target environment runs.

Separate what you **confirmed** (reproduced, measured, read in the real
code) from what is **plausible** and what is **rejected** (with the reason).
If a check cannot be done, say so under "Not checked"; never upgrade a
guess to a fact.

## 4. Decide and record

Write a compact research note in the issue, PR or a scratch doc:

- **Question and recommendation:** build / adjust / defer / reject, in one
  sentence.
- **Evidence:** the checks run, their results, and source links.
- **Fit with principles and goals:** which ones support the idea and which
  one conflicts.
- **Cost and risk:** effort, maintenance, reversibility, privacy/security.
- **Next step:** the smallest experiment or issue that would confirm the
  recommendation.

Research is read-only until the human (or the project's autonomous rules)
approves the recommendation. In the early life of a project the human is
expected to stay in the loop while principles and goals are being fleshed
out; evaluation of these three elemental skills - design-principles,
project-goals and empirical-research - is what lets agents make more
decisions on their own later, including deciding to update the skills when
the evidence says so.
