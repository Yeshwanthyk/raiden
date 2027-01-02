import { once } from "node:events";
import { createServer as createHttpServer } from "node:http";
import { connect, createServer } from "node:net";
import { join } from "node:path";
import { Schema } from "effect";
import { sandboxImage } from "../../deploy/sandbox.ts";
import { check } from "./linux-check.ts";
import { HOST, serve } from "./serve.ts";

const STATE = "/run/state";

const CONTAINERS = ["Session", "Box", "Egress"];

const portOf = Schema.decodeUnknownSync(Schema.Struct({ port: Schema.Number }));

const registry = async () => {
  const image = await sandboxImage();

  for (const load of image.blobs.values()) {
    await load();
  }

  const server = createHttpServer((request, response) => {
    const digest = /sha256:[a-f0-9]{64}$/u.exec(request.url ?? "")?.[0];

    const load =
      digest === image.digest ? async () => image.manifest : image.blobs.get(digest ?? "");

    if (load === undefined) {
      response.writeHead(request.url === "/v2/" ? 200 : 404).end();

      return;
    }

    void load()
      .then((bytes) => {
        response.writeHead(200, {
          "content-length": bytes.byteLength,
          "content-type":
            digest === image.digest
              ? "application/vnd.oci.image.manifest.v1+json"
              : "application/octet-stream",
          "docker-content-digest": digest,
        });
        response.end(request.method === "HEAD" ? undefined : bytes);
      })
      .catch(() => response.destroy());
  });

  server.listen(0, HOST);
  await once(server, "listening");

  return `${HOST}:${portOf(server.address()).port}/${image.repository}@${image.digest}`;
};

const [port = "", run = "", mode] = process.argv.slice(2);

const image = await registry();

if (mode === "check") {
  process.exit((await check(image, run)) ? 0 : 1);
}

await serve(Number(port), STATE, () => ({
  containers: CONTAINERS.map((name) => ({
    name: name.toLowerCase(),
    class_name: name,
    scheduling_policy: "durable_object",
    images: { app: { image } },
  })),
}));

const door = createServer((visitor) => {
  const raiden = connect(Number(port), HOST);

  visitor.pipe(raiden).pipe(visitor);

  visitor.on("error", () => raiden.destroy());
  raiden.on("error", () => visitor.destroy());
});

door.listen(join(run, "door.sock"));

await once(door, "listening");

process.stdout.write(`Ready at http://${HOST}:${port} · state in memory only\n`);
