import { Option, Schema } from "effect";
import { Created, ListFrame, Listing, Refused } from "./home.ts";
import type { CreateSession } from "./home.ts";
import { LiveFrame, Receipt } from "./session.ts";

export type Origin = {
  readonly base: string;
  readonly headers: Readonly<Record<string, string>>;
};

export type Endpoint = Origin & { readonly session: string };

export type Refusal = Refused["error"]["_tag"];

export class RequestFailed extends Error {
  readonly status: number;

  readonly refusal: Refusal | undefined;

  constructor(message: string, status: number, refusal?: Refusal) {
    super(message);
    this.status = status;
    this.refusal = refusal;
  }
}

const receiptOf = Schema.decodeUnknownOption(Schema.fromJsonString(Receipt));

const createdOf = Schema.decodeUnknownOption(Schema.fromJsonString(Created));

const listingOf = Schema.decodeUnknownOption(Schema.fromJsonString(Listing));

const projectOf = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ repo: Schema.String })),
);

const refusedOf = Schema.decodeUnknownOption(Schema.fromJsonString(Refused));

export const decodeFrame = Schema.decodeUnknownOption(Schema.fromJsonString(LiveFrame));

export const decodeListFrame = Schema.decodeUnknownOption(Schema.fromJsonString(ListFrame));

const socketUrl = (url: URL) => {
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";

  return url;
};

export const sessionUrl = (endpoint: Endpoint, leaf: string) =>
  new URL(`/api/sessions/${encodeURIComponent(endpoint.session)}/${leaf}`, endpoint.base);

export const liveUrl = (endpoint: Endpoint) => socketUrl(sessionUrl(endpoint, "live"));

export const listUrl = (origin: Origin) => socketUrl(new URL("/api/live", origin.base));

const answered = async <A>(
  response: Response,
  decode: (body: string) => Option.Option<A>,
  action: string,
) => {
  const body = await response.text();

  const value = decode(body);

  if (response.ok && Option.isSome(value)) {
    return value.value;
  }

  const refused = refusedOf(body);

  throw Option.isSome(refused)
    ? new RequestFailed(refused.value.error.message, response.status, refused.value.error._tag)
    : new RequestFailed(
        `${action} failed (${response.status}): ${body.slice(0, 200)}`,
        response.status,
      );
};

const command = async <A>(
  origin: Origin,
  url: URL,
  key: string,
  body: string,
  decode: (body: string) => Option.Option<A>,
) => {
  const response = await fetch(url, {
    method: "POST",
    headers: {
      ...origin.headers,
      accept: "application/json",
      "content-type": "application/json",
      "idempotency-key": key,
    },
    body,
    credentials: "same-origin",
    cache: "no-store",
  });

  return answered(response, decode, url.pathname);
};

export const submit = (endpoint: Endpoint, text: string, key: string) =>
  command(endpoint, sessionUrl(endpoint, "messages"), key, JSON.stringify({ text }), receiptOf);

export const createSession = (origin: Origin, request: typeof CreateSession.Type, key: string) =>
  command(origin, new URL("/api/sessions", origin.base), key, JSON.stringify(request), createdOf);

export const createProject = (origin: Origin, repo: string, key: string) =>
  command(origin, new URL("/api/projects", origin.base), key, JSON.stringify({ repo }), projectOf);

export const listSessions = async (origin: Origin) => {
  const response = await fetch(new URL("/api/sessions", origin.base), {
    headers: { ...origin.headers, accept: "application/json" },
    credentials: "same-origin",
    cache: "no-store",
  });

  return answered(response, listingOf, "List");
};
