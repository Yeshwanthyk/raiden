import { DurableObject } from "cloudflare:workers";
import type { FetchFunction } from "@earendil-works/pi-ai";
import { waitForContainer } from "./readiness.ts";

export const CHATGPT_RESPONSES = "https://chatgpt.com/backend-api/codex/responses";

const PORT = 8788;

const IDLE_MS = 5 * 60_000;

const START_TIMEOUT_MS = 30_000;

const HOP_HEADERS = new Set([
  "connection",
  "content-length",
  "host",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
]);

const NOT_PASSED_BACK = new Set([...HOP_HEADERS, "content-encoding"]);

const PROXY_SCRIPT = `
import http from "node:http";
import { Readable } from "node:stream";

const TARGET = ${JSON.stringify(CHATGPT_RESPONSES)};
const HOP = new Set(${JSON.stringify([...HOP_HEADERS])});
const BACK = new Set(${JSON.stringify([...NOT_PASSED_BACK])});

const server = http.createServer(async (req, res) => {
  if (req.method === "GET" && req.url === "/health") {
    res.writeHead(200, { "content-type": "text/plain" });
    res.end("ok");
    return;
  }
  if (req.method !== "POST" || req.url !== "/chatgpt") {
    res.writeHead(404);
    res.end("not found");
    return;
  }
  try {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = Buffer.concat(chunks);
    const headers = {};
    for (const [k, v] of Object.entries(req.headers)) {
      if (!HOP.has(k.toLowerCase()) && typeof v === "string") headers[k] = v;
    }
    const upstream = await fetch(TARGET, { method: "POST", headers, body });
    const out = {};
    upstream.headers.forEach((v, k) => {
      if (!BACK.has(k.toLowerCase())) out[k] = v;
    });
    res.writeHead(upstream.status, out);
    if (upstream.body) {
      Readable.fromWeb(upstream.body).pipe(res);
    } else {
      res.end();
    }
  } catch (err) {
    res.writeHead(502, { "content-type": "text/plain" });
    res.end(err instanceof Error ? err.message : String(err));
  }
});

server.listen(${PORT}, "0.0.0.0");
`;

type EgressContainer = Pick<Container, "running" | "images" | "start" | "setInactivityTimeout"> & {
  getTcpPort: (port: number) => Pick<Fetcher, "fetch">;
};

export class Egress extends DurableObject<Env> {
  #starting: Promise<void> | undefined;

  readonly #container: EgressContainer | undefined;

  constructor(
    ctx: DurableObjectState,
    env: Env,
    container: EgressContainer | undefined = ctx.container,
  ) {
    super(ctx, env);
    this.#container = container;
  }

  async #ensure(container: EgressContainer) {
    if (this.#starting !== undefined) {
      await this.#starting;

      return;
    }

    const start = (async () => {
      if (!container.running) {
        const image = container.images["app"];

        if (image === undefined) {
          throw new Error('This deploy has no "app" image for the egress container.');
        }

        container.start({
          image,
          entrypoint: ["node", "--input-type=module", "-e", PROXY_SCRIPT],
          enableInternet: true,
        });
      }

      await container.setInactivityTimeout(IDLE_MS);

      if (
        !(await waitForContainer(
          container.getTcpPort(PORT),
          "http://egress/health",
          START_TIMEOUT_MS,
          { retryNonErrors: true },
        ))
      ) {
        throw new Error("Egress container did not become ready in time.");
      }
    })().finally(() => {
      this.#starting = undefined;
    });

    this.#starting = start;
    await start;
  }

  async chatgpt(headers: Record<string, string>, body: ArrayBuffer) {
    const container = this.#container;

    if (container === undefined) {
      throw new Error("This deploy has no egress container.");
    }

    await this.#ensure(container);

    return container.getTcpPort(PORT).fetch("http://egress/chatgpt", {
      method: "POST",
      headers,
      body,
    });
  }
}

export const chatgptFrom = (egress: DurableObjectNamespace<Egress>) =>
  (async (input, init) => {
    const request = new Request(input, init);

    if (request.url !== CHATGPT_RESPONSES) {
      throw new Error(`Egress only sends ChatGPT requests to ${CHATGPT_RESPONSES}`);
    }

    const headers: Record<string, string> = {};

    request.headers.forEach((value, key) => {
      if (!HOP_HEADERS.has(key.toLowerCase())) {
        headers[key] = value;
      }
    });

    return egress.getByName("chatgpt").chatgpt(headers, await request.arrayBuffer());
  }) satisfies FetchFunction;
