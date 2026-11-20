import { Option, Schema } from "effect";
import { LiveFrame, Receipt } from "./session.ts";

export type Endpoint = {
  readonly base: string;
  readonly session: string;
  readonly headers: Readonly<Record<string, string>>;
};

export class RequestFailed extends Error {
  readonly status: number;

  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

const receiptOf = Schema.decodeUnknownOption(Schema.fromJsonString(Receipt));

export const decodeFrame = Schema.decodeUnknownOption(Schema.fromJsonString(LiveFrame));

export const sessionUrl = (endpoint: Endpoint, leaf: string) =>
  new URL(`/api/sessions/${encodeURIComponent(endpoint.session)}/${leaf}`, endpoint.base);

export const liveUrl = (endpoint: Endpoint) => {
  const url = sessionUrl(endpoint, "live");

  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";

  return url;
};

export const submit = async (endpoint: Endpoint, text: string, key: string) => {
  const response = await fetch(sessionUrl(endpoint, "messages"), {
    method: "POST",
    headers: {
      ...endpoint.headers,
      accept: "application/json",
      "content-type": "application/json",
      "idempotency-key": key,
    },
    body: JSON.stringify({ text }),
    credentials: "same-origin",
    cache: "no-store",
  });

  const body = await response.text();

  const receipt = receiptOf(body);

  if (!response.ok || Option.isNone(receipt)) {
    throw new RequestFailed(
      `Submit failed (${response.status}): ${body.slice(0, 200)}`,
      response.status,
    );
  }

  return receipt.value;
};
