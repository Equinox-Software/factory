---
name: verify-interaction
description: Verify that a UI actually works when a person uses it - keyboard navigation, focus management, forms, sliders, comboboxes, dialogs, drag and drop - in a real browser, not just by reading the code. Use whenever a change touches input handling, a11y attributes, tabindex, keydown/click/pointer/drag handlers, a dialog or drawer, a search/filter box, a wizard or any "does this still work" question - even if it type-checks. Drives the in-app browser and asserts on activeElement, aria attributes and rendered state.
---

# Verify interaction

Interaction bugs are rarely visible in the markup: a roving tabindex that
never sets `tabindex="-1"`, a dialog that does not trap focus, Enter that
submits nothing. Drive the page and assert on the resulting DOM state.

## Setup

Same as layout checking: start the dev server (`bun --smol run dev`), wait
for an HTTP 200, and open the page in the in-app browser
(`preview_open`) keeping the `tabId`. Re-snapshot after navigation or an
action, because `aria-ref` locators from a snapshot expire.

Interact with `preview_act` (click/type/press/scroll) using snapshot refs,
or dispatch events and assert in one `preview_evaluate` script when you need
exact control. Return structured data from the script - never screenshots of
prose.

## Keyboard checklist

For anything focusable and for every composite widget:

- **Tab order**: press Tab repeatedly; the sequence should follow the
  visual order and skip nothing interactive.
- **Roving tabindex**: for a group (chart bars, tabs, toolbar), exactly one
  item is a tab stop. Assert the distribution:

  ```js
  [...document.querySelectorAll('[data-item]')].map((el) => el.getAttribute('tabindex'))
  // expect one "0", the rest "-1"
  ```

  Then Arrow keys move both focus and the tab stop, Home/End jump to the
  ends, and the wrap behaviour is what the design says.
- **Activation**: Enter and Space on a `role="button"`, Escape closes
  dialogs/popups and returns focus to the opener.
- **Focus visibility**: focus a control and read its computed outline -
  a `:focus-visible` style must actually apply.
- **Focus trap and restore** in modals: Tab cycles inside, and closing puts
  focus back on the element that opened it.

```js
const el = document.querySelector('[data-item="0"]');
el.focus();
el.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
// then read document.activeElement
```

## Forms

- Synthetic `keydown` Enter can trigger Svelte handlers but does **not**
  trigger native form submission. Verify submission with
  `form.requestSubmit()` (or clicking the real submit button), then check
  the recorded request in the mock/dev server or the rendered result.
- Check validation: submit empty/invalid, read the error text and
  `aria-invalid`/`aria-describedby`, then fix and submit again.
- Check that the field values you typed survive a re-render (`preview_act`
  type, then read `input.value`).

## Pointers, sliders, drag and drop

- Click and pointer events: `preview_act` click, then assert the resulting
  class, aria state (`aria-pressed`, `aria-selected`, `aria-expanded`) or
  text.
- Sliders/ranges: set the value, dispatch `input`, and assert the visible
  label and the value the page would submit.
- Drag and drop can be simulated with a real `DataTransfer`:

  ```js
  const transfer = new DataTransfer();
  transfer.items.add(new File(['x'], 'x.png', { type: 'image/png' }));
  area.dispatchEvent(new DragEvent('dragenter', { bubbles: true, cancelable: true, dataTransfer: transfer }));
  area.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: transfer }));
  // assert the overlay appeared, then dispatch dragleave and assert it is gone
  ```

## Asserting

Prefer assertions that a broken build would actually fail:

- `document.activeElement`'s identity (a data attribute or aria label, not
  just "is an element").
- The set of tab stops, aria states, and the rendered text of the popup or
  panel that was supposed to open.
- Recorded backend requests (most repos' dev mocks expose a request log) to
  prove a submit sent the right method, path and body.

For each check report the observed value, not a verdict:

```
fwd bars: 14 bars, stops ["0","-1",...] -> ArrowRight -> active 1, stops one "0"
dialog: Escape closed it, focus back on the gear button
form: requestSubmit sent POST /api/... with {name: "x"}
```

Close the preview tab and stop the dev server when done.
