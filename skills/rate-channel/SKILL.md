---
name: rate-channel
description: Rate a Telegram channel's factuality on the Newsmix 1-5 scale with a short note, normalize its display name to Latin script when the title is not Latin, and write both into the Newsmix database when the session can. Use whenever a channel is to be rated, assessed, scored, screened or added to Newsmix, or its name cleaned up - "rate @rybar", "how factual is this channel", "normalize the display name of Рыбарь", "bewerte diesen Kanal", "set the display name to ...", "is this channel trustworthy", also for a list of channels from a chat export, a DB query or a forwarded post.
---

# Rate a channel and normalize its display name

Two outputs per channel, in the shape the Newsmix analysis job uses:

1. A **factuality rating** from 1 to 5 with one or two neutral English
   sentences explaining it.
2. A **Latin display name** - only when the channel's current name has letters
   outside the Latin script. The original title is never lost: it stays in
   `sources.channel_name`.

Then write both into the Newsmix Postgres if the session can write; if it
cannot, report the result and the SQL to apply it later.

## 1. Find the channel

The input can be `@username`, a `t.me` link, a numeric channel id, a forwarded
post, or just a title. Get at least: channel id (Bot API style, `-100…`),
username, title, about text, subscriber count, verified mark.

- **Telegram MCP tools** are the nicest source when present. Look for tools
  named like `tg_resolve`, `tg_channel_info`, `tg_history` (server names vary,
  e.g. `martin` or `michael` for specific accounts) with `search` instead of
  assuming a name. `tg_history` gives the posts.
- **Newsmix DB** (`sources`, `mn_post_text`): useful when the channel is
  already tracked - it has the stored original title, display name and posts.
- **Web**: for public channels `https://t.me/s/<username>` shows the recent
  posts without joining.

If none of these can reach the channel, say which step failed instead of
rating from the title alone.

## 2. Collect the evidence

Read up to **40 recent posts**, ideally from the last 30 days. The analysis job
needs at least 8 posts in 30 days to profile a channel; below that, rate what
is there but say the sample is thin and do not write the result without
asking.

Judge the channel in its own language - do not let a translation hide hedging,
sourcing or tone. Skip sticker-only and emoji-only messages; they carry no
claims. Note what the sample is: originals vs forwards, text vs video, which
languages.

## 3. Normalize the display name

The site shows `display_name` when set, else `channel_name`. Replace the name
when it contains a letter outside the Latin script (Cyrillic, Arabic, Hebrew,
Greek, ...) or when it uses "fancy" Unicode Latin letters as decoration
(𝐖𝐚𝐫 𝐍𝐞𝐰𝐬). Emoji, digits and punctuation do not count as letters. A name
that is already plain Latin stays unchanged.

Produce the name the way the job's prompt does:

- **Translate ordinary words into English**: "Киберпартизаны BY" becomes
  "Cyberpartisans BY", "Новости Донбасса" becomes "Donbas News".
- **Transliterate proper names, brands and personal names**: "Рыбарь" becomes
  "Rybar", "Два майора" becomes "Two Majors".
- **Keep** whatever is already Latin, and keep acronyms (ZSU, HUR, SBU).
- **Leave out emoji and decoration**, use title case, and keep it short.
- Clean the result with `scripts/clean_name.py` (the same rules as the job):
  it first folds fancy Unicode letters to plain ones (NFKC, so `𝐖𝐚𝐫 𝐍𝐞𝐰𝐬`
  becomes `War News`), then keeps letters, digits and ` -.,&'’()/!?:+#_`,
  drops everything else, collapses spaces, trims edge punctuation and caps
  the name at 120 chars. A name it rejects (empty, still non-Latin, no letter
  or digit) must not be used.

Examples:

| Original | Normalized |
| --- | --- |
| `Киберпартизаны BY` | `Cyberpartisans BY` |
| `⚡️ Новости Донбасса` | `Donbas News` |
| `Рыбарь 🇷🇺` | `Rybar` |
| `𝐖𝐚𝐫 𝐍𝐞𝐰𝐬` | `War News` |
| `DroneBomber✙` | unchanged - already plain Latin |

## 4. Rate the factuality

Score 1-5 for how factual the reporting is, not for which side it is on. A
pro-UA and a pro-RU channel get the same rubric:

| Score | Meaning |
| --- | --- |
| 1 | Frequently false or fabricated claims |
| 2 | Often misleading, unsourced or propaganda |
| 3 | Mixed |
| 4 | Mostly accurate and measured |
| 5 | Consistently factual, sourced and careful |

Signals worth weighing:

- Are claims attributed (official statements, named sources, links) or
  asserted bare?
- Does the channel distinguish confirmed facts from estimates, or label its
  own models and visualisations as such?
- Does it correct itself, hedge, or show both sides of disputed numbers?
- Aggregating official channels is not the same as verifying them - say so.
- Satire, memes and commentary lower the score only as far as they are
  presented as news.
- Numbers that do not match the shown evidence, old footage as new, or claims
  no other source carries count against.

Write the note as one or two neutral English sentences grounded in the sample,
e.g. "Relays official Ukrainian military statements and open-source strike
monitoring, but mixes them with unverified claims and sarcastic commentary; no
corrections are visible in the sample."

## 5. Report

Keep the reply compact, one block per channel:

```
Channel: DroneBomber✙ (@dronebomber, -1002247871075)
Display name: DroneBomber✙            (unchanged: already Latin)
Factuality: 3/5 - mixed
Note: Relays official Ukrainian military statements ...
Evidence: 100 posts read, 8 forwards, 65k subscribers
```

## 6. Write to Newsmix

Only for a channel that exists in `sources` (the rating tables are keyed by
its `channel_id`). Use `references/newsmix-write.sql` as the template.

- **Guard the name**: replace `display_name` only if it is still the value you
  rated - an editor may have fixed it meanwhile. The template does this.
- **Never write `sources.rating` or `sources.reliability`**: those are the
  editors' fields. Factuality and the Latin name live in
  `mn_channel_analysis`.
- A read-only DB tool cannot write. Find a write-capable path (for Newsmix:
  `psql` in the `nn-db` container on the deployment host, or an admin page/API),
  show the values, and ask before applying them unless the user asked to
  apply directly.
- If the channel is not a source yet, there is nowhere to store the rating:
  report it, and offer to add the channel as a source first.

## Pitfalls

- Do not translate a name that is already Latin.
- Do not rate from forwards alone - a pure aggregator is a different channel
  than one with its own reporting.
- A channel that only posts pictures, videos or stickers has little to judge;
  say so instead of guessing.
- Private channels need an invite link and a joined account; a `t.me/+hash`
  link alone does not show the posts.
