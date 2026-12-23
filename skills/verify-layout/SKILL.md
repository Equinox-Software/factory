---
name: verify-layout
description: Verify a UI change visually in a real browser at several viewports before calling it done. Use whenever a page, component, chart, form, drawer, modal, table or any Svelte/HTML/CSS change needs a visual check - "does this look right", "check the layout", "verify it renders", "check mobile/desktop", "no overflow", "screenshot it" - even if the change was only type-checked. Measures overflow, element boxes and computed styles at phone, tablet and desktop widths instead of guessing from the code.
---

# Verify layout visually

A type check says the code is valid, not that the page renders. A layout
change is verified when the page has been seen at real viewport sizes,
with numbers measured, not eyeballed from source.

## 1. Get the app running

Start the dev server in the background from the repo root (keep it `--smol`
on memory-tight machines), and wait for it to answer instead of sleeping:

```bash
bun --smol run dev
# then, in a loop with a timeout:
curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:<port>/<page>
```

The port comes from the repo's Vite config (often 5188 or 5173) or the
command output. If a dev server is already running, reuse it - do not start
a second one. If a page needs a signed-in viewer, look for the repo's dev-auth
switch (`MN_DEV_AUTH=<role> bun run dev`) before assuming the page is broken.

## 2. Open a preview tab

Use the in-app browser tools (`preview_open`, `preview_navigate`,
`preview_resize`, `preview_snapshot`, `preview_evaluate`, `preview_act`,
`t3_preview_close`). Open the page once and keep the returned `tabId`:

```
preview_open({ url: "http://127.0.0.1:<port>/<page>", open: false, reuseExistingTab: false })
```

If the in-app browser is not available in the session, say so and stop -
do not silently substitute another tool.

On a text-only model `preview_snapshot({ includeImage: true })` returns
"Cannot read image". That means the picture is just text for you, not that
the browser is broken: call it again without `includeImage` and read
`visibleText`, `interactiveElements`, `accessibilityTree`, `consoleEntries`
and `networkEntries`.

## 3. Sweep the viewports

Resize with `preview_resize({ tabId, mode: "freeform", width, height })`
and measure after each resize. At minimum:

| Name         | Size (w x h) |
| ------------ | ------------ |
| small phone  | 320 x 640    |
| phone        | 430 x 932    |
| phone, wide  | 932 x 430    |
| tablet       | 768 x 1024   |
| desktop      | 1280 x 800   |

For every size run one `preview_evaluate` that returns data, not prose:

```js
(() => {
  const doc = document.documentElement;
  const overflow = doc.scrollWidth - innerWidth;
  const box = (sel) => {
    const el = document.querySelector(sel);
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { x: Math.round(r.x), w: Math.round(r.width), h: Math.round(r.height) };
  };
  // Offending elements when something is too wide.
  const wide = overflow > 0
    ? [...document.querySelectorAll('*')]
        .filter((el) => el.getBoundingClientRect().right > innerWidth + 1)
        .slice(0, 10)
        .map((el) => ({ sel: el.tagName.toLowerCase() + '.' + String(el.className).split(' ').slice(0, 2).join('.'), right: Math.round(el.getBoundingClientRect().right) }))
    : [];
  return { width: innerWidth, overflow, main: box('main'), header: box('header'), wide };
})()
```

`overflow` must be 0 at every size for every page touched. The `wide`
list names the culprit when it is not - measure first, then fix the source.

Also check, where relevant:

- The page at both ends of its content: empty/error state, a few rows, many
  rows (long lists, tables, charts).
- Horizontal chrome: a rail or sidebar must actually offset content
  (`main`'s x grows by the rail width) and must be gone at phone widths.
- Vertical space: no giant empty gaps, no content squeezed into a corner.
- Text: no clipped labels - compare an element's `scrollWidth` with its
  `clientWidth` for truncation you did not intend.
- Dark/light theme, if the repo has a theme switch: toggle it and re-measure.

## 4. Common causes seen in practice

- `auto` grid tracks growing to max-content - use `minmax(0, 1fr)`.
- `fieldset` defaults to `min-width: min-content` - set `min-width: 0`.
- An absolutely positioned `sr-only` input escaping a scroll container -
  make the pill `relative`.
- Flex children without `min-w-0` refusing to shrink.
- A fixed-width chart, table or `svg` without `max-width: 100%`.
- Sticky elements offset by the wrong header height.

You can confirm a suspect without editing source: in `preview_evaluate`,
hide or restyle candidates live, re-measure, and only then change the code.

## 5. Report and clean up

End with the measurements, not "looks fine":

```
1280px: overflow 0, main 1184x..., rail 256px offset confirmed
768px:  overflow 0, two-column grid collapses to one
320px:  overflow 0
```

Close the tab you opened (`t3_preview_close({ tabId })`) and stop the dev
server when done.
