import { Option } from "effect";
import { Hex } from "effect/encoding";
import { sha256 } from "../core/sha256.ts";

export const NAVIGATION = new Set(["document", "iframe"]);

export const PREVIEW_LINK = /\/preview-link\/(\d{1,5})$/u;

export const PREVIEW_BASE = "/";

export const PREVIEW_PARAM = "raiden_preview";

export const PREVIEW_COOKIE = "__Host-raiden_preview";

export const LINK_LIFE = 5 * 60 * 1000;

export const PREVIEW_LIFE = 12 * 60 * 60 * 1000;

export const APP_TARGET = "app";

export type PreviewTarget = number | typeof APP_TARGET;

const CONTROL_PORT = 8080;

const LABEL = /^([0-9a-f]{16})-(\d{1,5}|app)$/u;

const LINK = /^([A-Za-z0-9_-]{1,64})\.(\d{1,5}|app)\.(\d{1,16})\.([0-9a-f]{32})\.([0-9a-f]{64})$/u;

const HELD = /^([A-Za-z0-9_-]{1,64})\.(\d{1,5}|app)\.(\d{1,16})\.([0-9a-f]{64})$/u;

const SITES = new Set(["same-site", "cross-site"]);

export type PreviewVars = {
  readonly PREVIEW_SUFFIX?: string | undefined;
  readonly PREVIEW_SECRET?: string | undefined;
};

const filled = (text: string | undefined) =>
  Option.fromUndefinedOr(text).pipe(Option.filter((value) => value !== ""));

export type Origin = { readonly suffix: string; readonly secret: string };

export const previewOrigin = (vars: PreviewVars) =>
  Option.all({ suffix: filled(vars.PREVIEW_SUFFIX), secret: filled(vars.PREVIEW_SECRET) });

export const onPreview = (origin: Origin, hostname: string) =>
  hostname.length > origin.suffix.length && hostname.endsWith(origin.suffix);

export const portOf = (text: string) => {
  const port = Number(text);

  return Number.isInteger(port) && port >= 1024 && port <= 65_535 && port !== CONTROL_PORT
    ? Option.some(port)
    : Option.none();
};

const targetOf = (text: string) =>
  Option.orElse(
    Option.filter(Option.some(text), (each) => each === APP_TARGET),
    () => portOf(text),
  );

const encoder = new TextEncoder();

const bytesOf = (text: string) =>
  Uint8Array.from({ length: text.length / 2 }, (_, index) =>
    Number.parseInt(text.slice(index * 2, index * 2 + 2), 16),
  );

const keyOf = async (secret: string, use: "link" | "cookie") =>
  crypto.subtle.importKey(
    "raw",
    await crypto.subtle.sign(
      "HMAC",
      await crypto.subtle.importKey(
        "raw",
        encoder.encode(secret),
        { name: "HMAC", hash: "SHA-256" },
        false,
        ["sign"],
      ),
      encoder.encode(`raiden-preview-${use}`),
    ),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign", "verify"],
  );

const signed = async (secret: string, use: "link" | "cookie", body: string) =>
  `${body}.${Hex.encode(new Uint8Array(await crypto.subtle.sign("HMAC", await keyOf(secret, use), encoder.encode(body))))}`;

const holds = async (secret: string, use: "link" | "cookie", body: string, mac: string) =>
  crypto.subtle.verify("HMAC", await keyOf(secret, use), bytesOf(mac), encoder.encode(body));

export const labelOf = async (session: string) => (await sha256(session)).slice(0, 16);

export const previewHost = async (origin: Origin, session: string, target: PreviewTarget) =>
  `${await labelOf(session)}-${target}${origin.suffix}`;

const placeOf = (origin: Origin, hostname: string) =>
  Option.fromNullishOr(
    onPreview(origin, hostname) ? LABEL.exec(hostname.slice(0, -origin.suffix.length)) : undefined,
  ).pipe(
    Option.flatMap((match) =>
      targetOf(match[2] ?? "").pipe(Option.map((target) => ({ label: match[1] ?? "", target }))),
    ),
  );

export const previewLink = async (
  origin: Origin,
  session: string,
  target: PreviewTarget,
  now: number,
  path = PREVIEW_BASE,
) => {
  const url = new URL(path, `https://${await previewHost(origin, session, target)}`);

  const nonce = Hex.encode(crypto.getRandomValues(new Uint8Array(16)));

  url.searchParams.set(
    PREVIEW_PARAM,
    await signed(origin.secret, "link", `${session}.${target}.${now + LINK_LIFE}.${nonce}`),
  );

  return url.href;
};

export const previewCookie = async (
  origin: Origin,
  session: string,
  target: PreviewTarget,
  now: number,
) =>
  `${PREVIEW_COOKIE}=${await signed(origin.secret, "cookie", `${session}.${target}.${now + PREVIEW_LIFE}`)}; Path=/; Max-Age=${PREVIEW_LIFE / 1000}; HttpOnly; Secure; SameSite=Lax`;

const pairsOf = (header: string | null) =>
  (header ?? "")
    .split(";")
    .map((pair) => pair.trim())
    .filter((pair) => pair !== "");

export const tokensOf = (header: string | null) =>
  pairsOf(header)
    .filter((pair) => pair.startsWith(`${PREVIEW_COOKIE}=`))
    .map((pair) => pair.slice(PREVIEW_COOKIE.length + 1));

export const withoutToken = (header: string | null) =>
  pairsOf(header)
    .filter((pair) => !pair.startsWith(`${PREVIEW_COOKIE}=`))
    .join("; ");

type Place = { readonly label: string; readonly target: PreviewTarget };

const fits = async (place: Place, session: string, target: string, expires: string, now: number) =>
  target === String(place.target) &&
  Number(expires) > now &&
  (await labelOf(session)) === place.label;

const linkOf = async (origin: Origin, place: Place, token: string, now: number) => {
  const match = LINK.exec(token);

  if (match === null) {
    return Option.none();
  }

  const [, session = "", target = "", expires = "", nonce = "", mac = ""] = match;

  return (await fits(place, session, target, expires, now)) &&
    (await holds(origin.secret, "link", `${session}.${target}.${expires}.${nonce}`, mac))
    ? Option.some({ session, nonce, expires: Number(expires) })
    : Option.none();
};

const heldOf = async (origin: Origin, place: Place, token: string, now: number) => {
  const match = HELD.exec(token);

  if (match === null) {
    return Option.none();
  }

  const [, session = "", target = "", expires = "", mac = ""] = match;

  return (await fits(place, session, target, expires, now)) &&
    (await holds(origin.secret, "cookie", `${session}.${target}.${expires}`, mac))
    ? Option.some(session)
    : Option.none();
};

export type Admission =
  | { readonly kind: "refused"; readonly status: number; readonly message: string }
  | {
      readonly kind: "admitted";
      readonly session: string;
      readonly target: PreviewTarget;
      readonly link: Option.Option<{ readonly nonce: string; readonly expires: number }>;
      readonly held: boolean;
    };

const refused = (status: number, message: string) => {
  const admission: Admission = { kind: "refused", status, message };

  return admission;
};

export const admit = async (origin: Origin, request: Request, now: number) => {
  const url = new URL(request.url);

  const place = placeOf(origin, url.hostname);

  if (Option.isNone(place)) {
    return refused(404, "Not found.");
  }

  if (
    SITES.has(request.headers.get("Sec-Fetch-Site") ?? "") &&
    request.headers.get("Sec-Fetch-Mode") !== "navigate"
  ) {
    return refused(403, "A preview answers only its own pages and navigations to it.");
  }

  const given = url.searchParams.get(PREVIEW_PARAM);

  const link = given === null ? Option.none() : await linkOf(origin, place.value, given, now);

  const held: Array<string> = [];

  for (const token of tokensOf(request.headers.get("Cookie"))) {
    held.push(...Option.toArray(await heldOf(origin, place.value, token, now)));
  }

  const session = Option.match(link, {
    onNone: () => held[0],
    onSome: (value) => value.session,
  });

  if (session === undefined) {
    return refused(
      403,
      given === null
        ? "Open the preview from raiden."
        : "This preview link has expired; open the preview from raiden again.",
    );
  }

  const admission: Admission = {
    kind: "admitted",
    session,
    target: place.value.target,
    link: Option.map(link, ({ nonce, expires }) => ({ nonce, expires })),
    held: held.includes(session),
  };

  return admission;
};

export const exchangePreviewLink = async (
  origin: Origin,
  url: URL,
  admission: Extract<Admission, { kind: "admitted" }>,
  now: number,
  spend: (nonce: string, expires: number) => boolean,
) => {
  const fresh =
    Option.isSome(admission.link) &&
    spend(admission.link.value.nonce, admission.link.value.expires);

  if (!fresh && !admission.held) {
    return Response.json(
      { error: "This preview link was already used; open the preview from raiden again." },
      { status: 403 },
    );
  }

  url.searchParams.delete(PREVIEW_PARAM);

  const headers = new Headers({
    Location: url.href,
    "Cache-Control": "no-store",
    "Referrer-Policy": "no-referrer",
  });

  if (fresh) {
    headers.set(
      "Set-Cookie",
      await previewCookie(origin, admission.session, admission.target, now),
    );
  }

  return new Response(null, { status: 302, headers });
};
