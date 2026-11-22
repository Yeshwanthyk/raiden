# Media

The owner sees a screenshot the agent took, an image they pasted and a clip they recorded inline in the
transcript, and the model reads the images.

## Behaviors

- M1: the `screenshot` tool shoots a public URL through Browser Run, stores the PNG in R2 and shows it
  as a tile under the turn; the tile opens the lightbox and Escape closes it.
- M2: a pasted image shows in the composer strip, uploads to R2 before Send, shows above the user
  bubble after, and reaches the model as `ImageContent`.
- M3: a recorded clip (MediaRecorder, WebM) uploads like an image, shows as a `<video>` tile, plays
  inline and is served with byte ranges.

## User entry points

- The chat composer: paste, `+` (attach) and `●` (record).
- `POST /api/sessions/<id>/files` and `GET /api/sessions/<id>/files/<file>`.

## Drive

1. `screenshot-inline`: start a session on the fixture asking for a screenshot of `https://example.com`;
   expect a screenshot tile whose image decodes at 1280 px wide, a 200 `image/png` read of its URL, and
   an answer that quotes the page's "documentation examples" sentence (which only the image holds).
   Reload, open the lightbox, close it with Escape.
2. `pasted-image-described`: paint "RAIDEN 42" on a 900x300 canvas, paste it as a PNG through a
   `ClipboardEvent`, send "What text is written in this image?"; expect the composer to take the
   paste, a 900 px image tile above the bubble, and an answer containing "RAIDEN 42".
3. `clip-plays-inline`: press Record (Chromium's fake capture device), stop after 3 s, send; expect a
   video tile that plays past 0.5 s and a 206 answer to `Range: bytes=0-99`.

## Proof

`screenshot-inline.png`, `lightbox.png`, `pasted-strip.png`, `pasted-described.png` and
`clip-inline.png` in the evidence directory, plus each step's JSON with the decoded width, the
file URL's status and type, and the model's answer.

## Gotchas

- Browser Run is a remote binding (`"remote": true`), so local runs need the `wrangler login`
  session and network, like Workers AI.
- R2 is local under `pnpm dev` (miniflare); `raiden-dev-files` is the stage bucket.
- The model never sees video: the message carries a note saying so.
- Headless Chromium usually refuses `getDisplayMedia`; the recorder then falls back to the camera,
  which the fake device feeds.
