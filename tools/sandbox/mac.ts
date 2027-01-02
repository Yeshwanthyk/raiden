import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { createServer, request as ask } from "node:http";
import type { IncomingMessage, Server, ServerResponse } from "node:http";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buffer } from "node:stream/consumers";
import { pipeline } from "node:stream/promises";
import { Schema } from "effect";
import { boxesIn } from "./boxes.ts";
import { BOX_SECRET } from "./contract.ts";
import { HOST, serve as serveRaiden } from "./serve.ts";

const REGISTRY = "registry.npmjs.org";

const CALL = /^\/(?<id>[\w-]+)\/(?<act>exec|kill|destroy)(?:\/(?<key>[\w-]+))?$/u;

const portOf = Schema.decodeUnknownSync(Schema.Struct({ port: Schema.Number }));

const listening = async (server: Server) => {
  server.listen(0, HOST);
  await once(server, "listening");

  return portOf(server.address()).port;
};

export const startMac = async (port: number, folder: string | undefined) => {
  const kept = folder !== undefined;

  if (folder !== undefined) {
    mkdirSync(folder, { recursive: true, mode: 0o700 });
  }

  const state = realpathSync(folder ?? mkdtempSync(join(tmpdir(), "raiden-box-")));

  const secret = randomUUID();

  const boxes = boxesIn({ root: join(state, "boxes"), env: {}, walls: true });

  process.on("exit", () => {
    boxes.stopAll();

    if (!kept) {
      rmSync(state, { recursive: true, force: true });
    }
  });

  const proxies = new Map<string, Promise<number>>();

  const proxyFor = async (id: string) => {
    const proxy = createServer((incoming, outgoing) => {
      const url = new URL(incoming.url ?? "/", "http://refused.invalid");

      if (url.host !== "github.internal") {
        outgoing.writeHead(403).end("The local box reaches GitHub through git only.\n");

        return;
      }

      const onward = ask(
        {
          host: HOST,
          port,
          method: incoming.method,
          path: `/__box/${id}${url.pathname}${url.search}`,
          headers: { ...incoming.headers, host: `${HOST}:${port}`, [BOX_SECRET]: secret },
        },
        (answer) => {
          outgoing.writeHead(answer.statusCode ?? 502, answer.headers);
          void pipeline(answer, outgoing).catch(() => outgoing.destroy());
        },
      );

      onward.on("error", () => outgoing.writeHead(502).end());
      void pipeline(incoming, onward).catch(() => onward.destroy());
    });

    proxy.on("connect", (incoming, box, head) => {
      if (incoming.url !== `${REGISTRY}:443`) {
        box.end("HTTP/1.1 403 Forbidden\r\n\r\n");

        return;
      }

      const registry = connect(443, REGISTRY, () => {
        box.write("HTTP/1.1 200 Connection established\r\n\r\n");
        registry.write(head);
        void Promise.all([pipeline(box, registry), pipeline(registry, box)]).catch(() => {
          registry.destroy();
          box.destroy();
        });
      });

      registry.on("error", () => box.destroy());
      box.on("error", () => registry.destroy());
    });

    return listening(proxy);
  };

  const serve = async (incoming: IncomingMessage, outgoing: ServerResponse) => {
    const { id, act, key = "" } = CALL.exec(incoming.url ?? "")?.groups ?? {};

    if (incoming.headers[BOX_SECRET] !== secret) {
      outgoing.writeHead(403).end();

      return;
    }

    if (id === undefined) {
      outgoing.writeHead(404).end();

      return;
    }

    if (act === "exec") {
      const proxy = proxies.get(id) ?? proxyFor(id);

      proxies.set(id, proxy);

      const output = boxes.run(id, key, await buffer(incoming), await proxy);

      outgoing.writeHead(200);
      outgoing.flushHeaders();

      for await (const chunk of output) {
        outgoing.write(chunk);
      }

      outgoing.end();

      return;
    }

    if (act === "kill") {
      boxes.kill(id, key);
    } else {
      boxes.destroy(id);
    }

    outgoing.writeHead(200).end();
  };

  const host = createServer((incoming, outgoing) => {
    void serve(incoming, outgoing).catch(() => outgoing.destroy());
  });

  const url = `http://${HOST}:${await listening(host)}`;

  await serveRaiden(port, state, () => ({
    main: "tools/sandbox/local.ts",
    vars: { LOCAL_BOX_URL: url, LOCAL_BOX_SECRET: secret },
  }));

  process.stdout.write(
    `Ready at http://${HOST}:${port} · state ${state} (${kept ? "kept" : "temporary"})\n`,
  );
};
