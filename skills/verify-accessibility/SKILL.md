---
name: verify-accessibility
description: Audit a page or component for accessibility in the browser - roles and ARIA state, labels, headings, landmarks, focus order, colour contrast, reduced motion - and report concrete findings with element selectors. Use whenever a UI change touches markup semantics, icons-only buttons, dialogs, tables, charts, forms, links or images, or when the user says "check a11y", "accessibility", "screen reader", "contrast", "aria", "keyboard only" or "is this usable". Complements verify-layout (visual) and verify-interaction (behaviour).
---

# Verify accessibility

An a11y pass checks what assistive technology and keyboard users actually
get: names, roles, states, order and contrast. Run it in the browser so the
findings are real, with selectors you can fix.

## Setup

Start the dev server (`bun --smol run dev`), wait for HTTP 200, open the
page with `preview_open` and keep the `tabId`. Re-snapshot after every
navigation. On a text-only model read the snapshot's `accessibilityTree` and
`visibleText` - that is exactly the data this skill needs.

## What to check

Run one `preview_evaluate` per concern and return structured findings.

### 1. Names and roles

- Every interactive element has an accessible name: `button`, `a`, `input`,
  `select`, `textarea`, elements with a `role` and handlers.
- Icon-only buttons carry `aria-label` or visually hidden text.
- Images: `alt` present (empty `alt=""` is correct only for decoration).
- Native elements are preferred over `role="button"` on a `div`; if the
  role is there, so must be the keyboard handlers.

```js
[...document.querySelectorAll('button, a[href], [role="button"], input, select, textarea')]
  .filter((el) => !(el.getAttribute('aria-label') || el.textContent.trim() || el.getAttribute('title') || el.labels?.length))
  .map((el) => el.outerHTML.slice(0, 120))
```

### 2. ARIA state and relationships

- `aria-expanded`, `aria-pressed`, `aria-selected`, `aria-checked`,
  `aria-current` change when the widget changes (toggle it and re-read).
- `aria-controls` points at an id that exists; tabs have `role="tab"`,
  `aria-selected`, and their panel has `role="tabpanel"` + `aria-labelledby`.
- Dialogs: native `<dialog>` or `role="dialog"` with `aria-modal` and
  `aria-labelledby`; the background is inert while it is open.
- Nothing references a missing id (`aria-describedby`, `aria-labelledby`,
  `for`, `aria-controls`, `aria-owns`).

### 3. Structure

- One `h1`, headings in order (no `h2` -> `h4` jumps).
- Landmarks: `header`/`nav`/`main`/`footer`, and a skip link as the first
  focusable element that jumps to `#main`.
- Lists are lists, tables have `th` with `scope`, forms group with
  `fieldset`/`legend` where it matters.

### 4. Focus order and visibility

Tab through the page once: the order matches the visual order, nothing
focusable is hidden, and every focused element has a visible focus style
(read `getComputedStyle(el).outlineStyle/outlineWidth` after focusing).

### 5. Contrast

Compute it from computed styles for text and for key UI boundaries:

```js
const lum = (c) => {
  const [r, g, b] = c.match(/\d+(\.\d+)?/g).slice(0, 3).map(Number).map((v) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const ratio = (a, b) => {
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
  return Math.round(((hi + 0.05) / (lo + 0.05)) * 100) / 100;
};
// for a sample of small text elements: ratio(getComputedStyle(el).color, background)
```

Small text needs 4.5:1, large text (>= 24px, or 18.66px bold) 3:1, and
interactive boundaries 3:1. Walk up ancestors until a non-transparent
background is found.

### 6. Motion and media

- `prefers-reduced-motion: reduce` stills animations (check the CSS uses
  `motion-reduce:` or a media query; emulate it if the browser allows).
- Autoplaying video/audio is muted, captioned or controllable.
- No content flashes more than three times per second.

## Report

Group findings by severity, each with the selector, the problem and the fix:

```
High   button.icon-only (chart gear): no accessible name -> add aria-label
Medium a[href="/compare"]: aria-controls="tab-2" but #tab-2 is missing
Low    h3 follows h1 in the weekly card -> make it h2
```

Do not claim a page is accessible because it "looks semantic" - only report
what was observed in the browser. Close the tab and stop the dev server.
