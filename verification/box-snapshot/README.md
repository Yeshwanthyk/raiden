# Box snapshot capture

`bash verification/box-snapshot/run.sh` proves the capture half of board #15 in a real Chromium: a published Box app is served on its own origin with the real injected bridge, the raiden shell reads it from a different origin, and a third origin tries to solicit the same text.

The runner installs esbuild under ignored `work/box-snapshot/tools/`, bundles `parent.ts` (the shell page, using the real `boxSnapshotOf`), starts three loopback servers (shell, app, foreign site) and drives them with `playwright-core`. It needs a Chromium that `playwright-core` can launch, the same requirement as `pnpm verify`; set `CHROME_PATH` to use a specific binary. A screenshot lands in `work/box-snapshot/verification.png`.

What it checks:

| Area            | Check                                                                                                                                                                          |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Text            | published text and title are captured; hidden nodes and form values are not; `?raiden_preview=` style parameters are redacted; text is bounded                                 |
| Inert           | markup-looking page text is stored literally and rendered with `textContent`, so nothing executes                                                                              |
| Passive         | no `fetch`, `XMLHttpRequest`, `sendBeacon` or storage write happens while capturing                                                                                            |
| Live            | text added after load is captured; each snapshot carries the capture time and keeps it through the shell throttle                                                              |
| Binding         | only the current frame of the current Box is accepted; a stale frame that keeps posting is ignored; a message bound to another origin is ignored                               |
| Empty           | an app with only hidden content reports empty text; a page without the bridge reports nothing                                                                                  |
| Hidden          | a frame the shell has hidden does not overwrite the saved copy, and captures again when visible                                                                                |
| Confidentiality | a foreign site that embeds the app and sends crafted `raiden-box-host` requests receives no snapshot, because the bridge only ever posts to the shell origin from `APP_ORIGIN` |

Not covered here: a real Box container, the preview-link exchange and its cookies, nested app documents reached by navigation (covered by `src/box/snapshot.test.ts` and `src/box/object.test.ts`), and the reader's storage, pins and offline view.
