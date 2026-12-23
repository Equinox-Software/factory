---
name: changelog
description: Write proper changelog entries and release notes for a project - derive them from the actual commits and diffs, keep only user-visible changes, merge same-day entries, and match the repo's changelog format (CHANGELOG.md, an in-app "What's new" page or a machine-readable changelog module). Use whenever a change needs a changelog entry, a release needs notes, or the user says "add to the changelog", "write release notes", "what changed for users", "update the What's new page", or a feature is finished and the repo keeps a changelog.
---

# Changelog entries

A changelog is for the people using the product, not for the people who
built it. One entry answers: *what can I now do, see or stop worrying
about?* Everything else - refactors, tests, tooling, deployments - stays
out.

## 1. Find the changelog and its rules first

- Look for `CHANGELOG.md`, `changelog.md`, `HISTORY.md`, a `changelog.ts`
  module or a "What's new" page, and read the repo's `AGENTS.md` /
  `CONTRIBUTING.md` for changelog rules. They win over this skill.
- Read the last 10-20 existing entries before writing one. Match their
  heading style, tense, bullet format, date format, whether they use
  categories, version numbers, links or emoji.
- Identify the format:
  - **Keep a Changelog**: `## [Unreleased]` / `## [1.4.0] - 2026-03-02`
    with `### Added`, `### Changed`, `### Fixed`, `### Removed`,
    `### Deprecated`, `### Security`.
  - **In-app page**: a markdown file or a typed array (e.g.
    `{ date, title, items }`), usually newest first.
  - **Release notes**: grouped by version, written for the release.

## 2. Gather what actually changed

- Work from the real changes, not from memory: `git log --oneline
  <last-release>..HEAD`, then read the diffs or commits that look
  user-facing. If the changelog's last entry has a date, use commits since
  that date.
- For every commit decide: does a user of the product notice this?
  - **Yes** - new feature, changed behaviour, fixed bug, removed or
    renamed thing, performance the user feels, security fix.
  - **No** - refactors, internal APIs, renamed variables, dependency
    bumps that change nothing visible, CI, test-only changes, dev tooling,
    typo fixes in code comments, docs unless the docs are the product.
- When unsure, ask: could a user file a ticket titled with this? If not,
  leave it out.
- One entry per UTC day where the repo does that: if today's entry already
  exists, add bullets to it instead of creating a second section.

## 3. Write the entry

Rules that hold in every format:

- **Plain words, user's vocabulary.** Name the thing the user sees ("the
  search form", "the map", "Export as PDF"), not the module or function.
- **Say what changed and what it means for them**, not how it was built.
- **One change per bullet**, short - a line or two. Long explanations go
  in the docs.
- **No ticket numbers, commit hashes, PR links or "wip"** unless the
  repo's existing entries do that.
- **No marketing.** "Blazing fast" is not an entry; "Search results load
  in under a second" is.
- **No internal names**: no service names, endpoints, tables, queues,
  deployment steps or host names.
- Keep the tense consistent with the existing entries (most repos use
  past tense or noun phrases).

Bad:

- `Fixed an issue where the layout engine's cache key collided`
- `Refactored checkout into a provider abstraction`
- `Updated dependencies`
- `feat(search): Add autocomplete` (a commit message, not an entry)

Good:

- `Search now suggests matching places as you type`
- `Fixed cart totals rounding to the wrong cent for some discounts`
- `Checkout remembers the last payment method you used`

### Categorising

Use the repo's categories if it has them; otherwise:

- **Added** - something new the user can do or see.
- **Changed** - existing behaviour now works differently.
- **Fixed** - a bug that hit users is gone.
- **Removed** - something is gone (say what replaces it).
- **Deprecated** - still works, will be removed; say what to use instead.
- **Security** - a vulnerability was closed (describe impact, not the exploit).

## 4. Version and date

- If the repo releases with versions: put unreleased work under
  `Unreleased` until the release, then move it into a version heading with
  today's UTC date. Follow the repo's version scheme (semver: breaking =
  major, new feature = minor, fix = patch).
- If the repo only has daily entries, use the UTC date and keep entries
  newest first if the file is ordered.

## 5. Verify before finishing

- Re-read the entry next to neighbouring ones: same shape, same tone,
  nothing that would mean nothing to a user.
- Cross-check coverage: every user-visible commit in the range has an
  entry, and nothing internal slipped in.
- Render it if there is a page: check the markdown (no broken links,
  no empty sections) or open the "What's new" page in the app.
- Run the repo's checks if the changelog is code (a typed array must
  type-check and its tests pass).
- Commit it with the change it describes when the repo expects that, or as
  `docs(scope): Add changelog entry for ...` if it stands alone.
