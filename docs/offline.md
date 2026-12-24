# Offline reading

Raiden's web reader keeps a bounded, passive copy of what you were reading so a cold start
works with no network. It is read-only: saved text cannot send, replay or change anything on the
server.

## What is kept

In this browser's IndexedDB database `raiden-offline`:

- `items`: the last text of chats you opened (user and assistant lines, no tool noise) and the
  last text of a Box app, each with a title, `savedAt`, `fresh`, `pinned` and a normalized
  `position` (0–1).
- `meta/sidebar`: the sidebar list (session rows, Box rows, projects) as JSON.

Bounds: at most 20 items and 1.5 MB of text, 300 sidebar rows, 100 Box rows. Unpinned copies
expire after 7 days; pinned copies stay until you clear them. Text is capped at 20 000 characters
per item: a chat keeps its newest text, a Box keeps its start, and the reader says when text was cut.
The sidebar list is saved only while online, so reading offline does not extend its expiry.

Never stored: tokens, cookies, JWTs, raw API bodies, Box HTML, or anything executable. The
service worker never caches `/api/` responses, so every API call and the Access check stay
network-only.

## Reach states

One probe of `/api/health` separates the cases a failed request cannot:

| State         | Meaning                                    | Reader behaviour                           |
| ------------- | ------------------------------------------ | ------------------------------------------ |
| `online`      | The server answered                        | Live app; saved copies are refreshed       |
| `offline`     | This device has no network                 | Saved copies, "This device is offline"     |
| `unreachable` | Device online, server not answering        | Saved copies, "The server isn't answering" |
| `failing`     | Server answered 5xx (including key outage) | Saved copies kept, "answered <status>"     |
| `uncertain`   | Any other answer, such as a 404            | Saved copies kept but locked               |
| `denied`      | 401/403 or an Access login redirect        | Saved copies removed here and on iOS       |

One failed probe does not replace the live app. When the reader was online, a second probe 1.5 s
later must also fail; a refusal or a device with no network takes effect at once. Visible tabs probe
every 30 s while online and every 5 s while away.

A refusal is never treated as offline: the probe treats 401, 403, an opaque redirect and a
redirect to `*.cloudflareaccess.com` as `denied`, clears the database and posts `{type:"clear"}`
to the iOS bridge. A 5xx keeps the copies and only changes the notice.

## Service worker

`public/sw.js` keeps the app shell and its same-origin assets in `raiden-offline-<hash>`, where the
hash is of the shell HTML. A pointer cache (`raiden-shell-pointer`) names the build that is complete
and current.

- Install fetches the shell and every asset it references. If any of them fails, install fails and
  the previous build keeps running; a partial build is never promoted.
- A navigation that answers with different HTML promotes that build only after all of its assets
  are cached, then points at it and drops the older cache. An interrupted deploy therefore leaves
  the previous offline build intact.
- Only an HTML navigation can promote a build, so opening an image or a file never replaces the
  offline shell. An asset that answers with HTML counts as missing.
- `/api/`, `/mcp`, `/hooks/`, `/cdn-cgi/` and the pointer are skipped; API auth stays network-only.
- A 5xx navigation falls back to the cached shell, so an outage still shows saved copies.
- A refused response (401, 403, opaque redirect or an Access login page) is returned as-is, never
  served from cache, and clears the saved database: the service worker messages open clients
  (`raiden:offline-cleared`) so they close their connection, and deletes the database in the
  background. The sign-in page never waits for that: one delete request stays queued until the last
  tab lets go. This covers the case where Access answers the page request and the app itself
  never boots, and it works with another tab open.

## Races

- `raiden:offline:epoch` is bumped by every clear, disable and account switch. A save that started
  before the bump re-checks the epoch before and after writing, and deletes what it wrote if the
  epoch moved.
- `raiden:offline:cleared` holds the last clear time. A save whose source data (`fresh`) was read
  before that time is dropped, so a queued snapshot from before a clear cannot repopulate it.
- Older data never replaces newer data: a save with `fresh` older than the stored `fresh` is
  ignored, so a stale pre-reconnect snapshot cannot overwrite a fresh one.
- `storage` events keep other tabs in step with clears, disables and identity changes.
- Every read-modify-write (pin, position, save) runs inside one IndexedDB transaction, and the
  in-memory fallback applies the same change atomically, so a concurrent pin and save keep both.
- A Box capture carries `capturedAt` (epoch ms taken before any throttle). A queued event captured
  before a clear is dropped, and a missing `capturedAt` is explicit: it is treated as "now" and the
  schema keeps the field optional so callers and tests see the difference.
- Reconnect always asks for a fresh authoritative snapshot; the per-socket `rev` is never used as a
  durable cursor.

## Identity and privacy

Saved copies belong to one server origin and one signed-in principal. `/api/health` reports a
principal the Worker derives from the account Access validated (the dev email locally), never from
a client-supplied header, and the reader rebinds on every successful probe; a different principal
wipes what the previous one left. Without a principal in the answer no new copy is saved, and a
device that has never bound one reads nothing. Settings → Offline has a per-device switch (off
clears everything) and Clear (removes every copy, including pinned ones).

## Box contract

The Box thread saves text either by importing `saveBoxSnapshot({id,title,text})` from
`src/ui/offline.ts` or by dispatching:

```js
window.dispatchEvent(new CustomEvent("raiden:box-snapshot", { detail: { id, title, text } }));
```

Both respect the preference, the bounds and the races above. The reader renders `/b/:id` and
`/s/:id` from saved text with a title, saved time, pin control and restored reading position, and
never renders saved text as HTML.

## iOS bridge

When the preference is on and `window.webkit.messageHandlers.raidenOffline` exists, every change
posts one of:

```json
{ "type": "snapshot", "items": [{ "id": "…", "title": "…", "text": "…", "kind": "chat", "savedAt": 1700000000000, "pinned": false, "position": 0.5 }], "expiresAt": 1700604800000 }
{ "type": "clear" }
```

Timestamps are milliseconds, `position` is normalized 0–1, the payload is trimmed to stay under
2 MiB, and `clear` is posted on a refusal, a disable or an explicit clear.

## Verifying

`bash verification/offline/run.sh` builds the app, serves it with `wrangler dev`, and drives real
Chromium and WebKit: offline cold restart, saved chat and Box readers, pin, reading position,
sidebar list, reconnect, a real 401 refusal that clears the cache, and a real 5xx that keeps it.
`node verification/offline/races.mjs` runs the two-tab and storage-race checks against the dev
server.
