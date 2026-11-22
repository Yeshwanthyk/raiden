import { Option } from "effect";

export const PREVIEW_PARAM = "raiden_preview";

export const PREVIEW_LIFE = 12 * 60 * 60 * 1000;

const CONTROL_PORT = 8080;

export const PREVIEW_PATH =
  /^\/api\/sessions\/([A-Za-z0-9_-]{1,64})\/preview\/(\d{1,5})(?:\/.*)?$/u;

export const previewHost = (env: { readonly PREVIEW_HOST?: string }) =>
  Option.fromUndefinedOr(env.PREVIEW_HOST).pipe(Option.filter((host) => host !== ""));

export const portOf = (text: string) => {
  const port = Number(text);

  return Number.isInteger(port) && port >= 1024 && port <= 65_535 && port !== CONTROL_PORT
    ? Option.some(port)
    : Option.none();
};

export const previewBase = (session: string, port: number) =>
  `/api/sessions/${session}/preview/${port}/`;

export const previewLink = (host: string, session: string, port: number, token: string) => {
  const url = new URL(previewBase(session, port), `https://${host}`);

  url.searchParams.set(PREVIEW_PARAM, token);

  return url.href;
};

const pairsOf = (header: string | null) =>
  (header ?? "")
    .split(";")
    .map((pair) => pair.trim())
    .filter((pair) => pair !== "");

export const tokensOf = (header: string | null) =>
  pairsOf(header)
    .filter((pair) => pair.startsWith(`${PREVIEW_PARAM}=`))
    .map((pair) => pair.slice(PREVIEW_PARAM.length + 1));

export const withoutToken = (header: string | null) =>
  pairsOf(header)
    .filter((pair) => !pair.startsWith(`${PREVIEW_PARAM}=`))
    .join("; ");

export const previewCookie = (session: string, token: string) =>
  `${PREVIEW_PARAM}=${token}; Path=/api/sessions/${session}/; Max-Age=${PREVIEW_LIFE / 1000}; HttpOnly; Secure; SameSite=Lax`;

export const mintToken = () =>
  Array.from(crypto.getRandomValues(new Uint8Array(32)), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
