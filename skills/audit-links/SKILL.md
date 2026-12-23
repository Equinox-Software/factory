---
name: audit-links
description: Systematically check an app's links and navigation - internal routes that 404 or point nowhere, anchors that do not resolve, external links missing rel attributes, in-app hops that force a full reload, URL state that is lost on reload/back, and dead ends in menus, breadcrumbs or footers. Use whenever the user mentions linking, navigation, broken links, 404s, "check all the links", a sitemap or menu change, a moved/renamed route, or before a release of a many-page site.
---

# Audit links

A link audit is a measurement, not a read-through. Collect every link the
app renders, resolve each one, and report the ones that fail or misbehave.

## 1. Collect the links

Two sources, use both:

- **Rendered pages** (catches menu items, cards, footers, conditional
  links): in the in-app browser, one `preview_evaluate` per page:

  ```js
  [...document.querySelectorAll('a[href]')].map((a) => ({
    href: a.getAttribute('href'),
    text: a.textContent.trim().slice(0, 60),
    external: a.origin && a.origin !== location.origin
  }))
  ```

  Visit the app's top-level pages (home, each nav item, a detail page, the
  account page) so every menu and footer is covered once.

- **The route tree** (catches routes nothing links to): list the framework's
  route files/directories and compare them with the collected hrefs. A
  route with no inbound link is either dead or missing from the navigation.

## 2. Resolve each internal link

Normalise dynamic paths to real ids first (`/channel/{id}` -> a real id from
the mock or dev data). Then request each path - a quick `curl -s -o
/dev/null -w '%{http_code}'` against the dev server, or
`preview_navigate` for pages that need the browser - and record the status.

- 404/500: broken. Find whether the route was renamed, removed, or whether
  the link builds the path wrong.
- Redirect that loses information (query/filter/tab): broken URL state.
- Anchor links (`#section`): the target id must exist on the page.

## 3. Check navigation behaviour

- Internal hops use client-side navigation (`<a>` handled by the router,
  `goto`/`openHref`) - not `window.location.href` or a plain `<a>` that
  reloads the whole app.
- The back button restores the previous view, including filters, tabs and
  search, because they live in the URL.
- The current page is marked in the nav (`aria-current="page"`, active
  class).
- Deep links open the right state directly (the same URL pasted in a fresh
  tab), not only after clicking through.
- No dead ends: every 404, login and permission page links somewhere back.

## 4. External links

- `target="_blank"` always carries `rel="noopener"` (and `noreferrer` if the
  project wants it).
- Fetch each external URL once (`curl -sIL -o /dev/null -w '%{http_code}'
  <url>`) and flag the dead or moved ones; do not silently drop links that
  only redirect.
- `mailto:`/`tel:` links are well-formed.

## 5. Report

A table per problem, with the page it was found on and the fix:

```
404   /newsmix/channel/42  linked from /newsmix/stats card  -> route is /newsmix/channel/42/edit?
reload /compare -> <a href> forces full reload             -> use openHref
lost  /search?q=drone  back button drops q                 -> read params from page.url
```

Fix the trivial ones (typos, missing rel, wrong anchor), and for anything
structural (moved route, missing nav entry) make the change where the route
or nav is defined, then re-run the collection to confirm zero broken links.
