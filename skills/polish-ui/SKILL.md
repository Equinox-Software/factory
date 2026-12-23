---
name: polish-ui
description: Review and improve the UI/UX of an existing screen or flow - spacing and hierarchy, empty/loading/error states, affordances, consistency, responsive behaviour, copy, feedback, and navigation/linking. Use whenever the user says "polish", "clean up", "make it nicer", "improve the UX", "this feels cluttered", "tighten the layout", or after a feature is built and needs a design pass. Works from a rendered page in the browser, not from taste alone.
---

# Polish UI/UX

Polish is not decoration: it is removing friction. Find the friction by
using the page like a person would, then fix each item with the repo's own
design system.

## 1. See the current state

Load `verify-layout` and open the page in the in-app browser. Resize
through phone (320-430), tablet (768) and desktop (1280+). Snapshot the
text/accessibility tree and note, in order of severity:

- **Broken**: overflow, clipped text, unreachable controls, wrong z-index,
  a control that does nothing.
- **Confusing**: unlabeled icons, ambiguous buttons, a state with no
  explanation, destructive actions without a confirmation.
- **Wasteful**: large empty gaps, a one-line card stretching across the
  page, controls squeezed into a corner, redundant headings.
- **Inconsistent**: different button sizes/radii/spacings for the same
  role, mixed icon styles, inconsistent capitalisation or date formats.
- **Missing states**: no loading skeleton, no empty state, a raw error.

## 2. Check every state

For each interactive surface exercise: initial/loading, empty, error,
few items, many items, long text, and the disabled/permission state.
Most "polish" work is really the empty and error states.

## 3. Improve with the design system

- Prefer the repo's components and daisyUI/Tailwind utilities over custom
  CSS. If a custom class is needed, it lives where the repo keeps styles.
- Establish one spacing rhythm (e.g. 2/4/6/8) and one hierarchy per screen:
  one page title, section headings, then content.
- Make hit targets at least 44x44 where the device is touch.
- Feedback: every action that waits shows a pending state, every result is
  announced (toast, inline message, or updated content).
- Copy: short, specific, in the user's language, through the i18n catalog.
- Dark mode and reduced motion, if the repo supports them.

## 4. Navigation and linking

Links are UX too:

- Internal links use the framework's client-side navigation (SvelteKit
  `goto`/`<a>`/`openHref`) - never `window.location` for an in-app hop.
- Every page has a clear current-location marker (`aria-current`, active
  nav item) and a way back (breadcrumb or back link).
- Link text says where it goes ("Open the channel", not "here").
- Filter/tab/search state is reflected in the URL so the view can be
  shared and reloaded; back/forward restore it.
- External links open safely (`rel="noopener"`) and are marked as leaving
  the app if the design says so.
- Details/sheets/drawers are addressable (deep link) when the app's pattern
  allows it.
- No dead ends: 404 and permission pages offer a route back.

Load the `audit-links` skill for a systematic link check of the whole app.

## 5. Verify, then report

Re-measure after each change (`verify-layout`), re-drive the interactions
(`verify-interaction`), and run the repo's check/lint/test before
committing. In the report, list the changes by category (fixed, clarified,
tightened, made consistent) with the measured before/after where there are
numbers - "card width 1184px -> 720px at 1280px", not "looks better".
