# Access

Only the owner reaches raiden: through Cloudflare Access on a stage, through `.dev.vars` locally.

## Behaviors

- A1: locally, with `RAIDEN_DEV=1` and `RAIDEN_DEV_EMAIL` listed in `ACCESS_EMAILS`, every
  request is admitted without a token.
- A2: on the stage, a request without an Access service token never gets the 200 health body.
- A3: on the stage, a request with the service token is admitted (Access, then the Worker's own
  JWT check against `ACCESS_TEAM_DOMAIN` and `ACCESS_AUD`).
- A4: a state-changing `/api` request from a foreign `Origin` answers 403.

## User entry points

- Any request to the Worker; Access sits in front of all of them on a stage.

## Drive

1. A1 and A3: step `doctor-health` answers 200 (local, or stage with the token).
2. A2 (stage only): step `access-refuses-anonymous`, `GET /api/health` with no headers and
   redirects not followed: expect anything but 200 (Access answers 302 to its login page or 401
   or 403).
3. A4: `POST .../ping` with `Origin: https://elsewhere.example`: expect 403.

## Proof

`01-doctor-health.json`, the stage run's `01-access-refuses-anonymous.json`, and
`07-cross-site-refused.json`.

## Gotchas

- Locally the Access edge does not exist; A2 and A3 are reachable only with `--stage dev`.
- `RAIDEN_DEV=1` on a Worker that has `ACCESS_AUD` refuses every request with 500; if the stage
  doctor shows that message, the dev var leaked into the stage's secrets.
