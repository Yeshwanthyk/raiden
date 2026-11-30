import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { assemble, cachedLayer, fetched, layerOf, sha, tar, text, utf8 } from "./oci.ts";

const previousCache = process.env.RAIDEN_IMAGE_CACHE;

let directory = "";

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), "raiden-image-cache-"));
  process.env.RAIDEN_IMAGE_CACHE = directory;
});

afterEach(async () => {
  if (previousCache === undefined) {
    delete process.env.RAIDEN_IMAGE_CACHE;
  } else {
    process.env.RAIDEN_IMAGE_CACHE = previousCache;
  }

  await rm(directory, { recursive: true, force: true });
});

const archive = (value: string) => {
  const raw = tar([{ path: "tool", mode: 0o755, body: utf8(value) }]);

  return { raw, compressed: new Uint8Array(gzipSync(raw)) };
};

describe("image layer cache", () => {
  it("reuses pinned bytes by digest across source URLs and repairs damaged downloads", async () => {
    const digest = sha(utf8("first"));

    expect(text(await fetched("data:,first", {}, "test", digest))).toBe("first");
    expect(text(await fetched("data:,second", {}, "test", digest))).toBe("first");

    await writeFile(join(directory, "blobs", digest), "damaged");

    expect(text(await fetched("data:,first", {}, "test", digest))).toBe("first");

    await expect(fetched("data:,wrong", {}, "test", sha(utf8("expected")))).rejects.toThrow(
      "content does not match",
    );
    expect(await readdir(join(directory, "blobs"))).toStrictEqual([digest]);
  });

  it("does not cache unpinned responses", async () => {
    expect(text(await fetched("data:,token", {}, "token"))).toBe("token");
    expect(await readdir(directory)).toStrictEqual([]);
  });

  it("reuses a built layer and invalidates only changed inputs or recipes", async () => {
    let builds = 0;

    const build = async () => {
      builds += 1;

      return archive("binary");
    };

    const cold = await cachedLayer(["recipe-v1", "binary-v1"], build);
    const warm = await cachedLayer(["recipe-v1", "binary-v1"], build);

    expect(builds).toBe(1);
    expect(warm.layers).toStrictEqual(cold.layers);
    expect(warm.diffIds).toStrictEqual(cold.diffIds);
    expect(await warm.blob()).toStrictEqual(await cold.blob());

    await cachedLayer(["recipe-v1", "binary-v2"], build);
    await cachedLayer(["recipe-v2", "binary-v2"], build);

    expect(builds).toBe(3);

    const run = { Env: [], Entrypoint: ["node", "/bridge"], WorkingDir: "/" };
    const first = assemble("test", [warm, layerOf(utf8("bridge-v1"))], run);
    const changed = assemble("test", [warm, layerOf(utf8("bridge-v2"))], run);

    expect(changed.digest).not.toBe(first.digest);
    expect([...changed.blobs.keys()][0]).toBe([...first.blobs.keys()][0]);
    expect([...changed.blobs.keys()][1]).not.toBe([...first.blobs.keys()][1]);
  });

  it("rebuilds a layer when its metadata or blob is damaged", async () => {
    let builds = 0;

    const build = async () => {
      builds += 1;

      return archive("binary");
    };

    const cold = await cachedLayer(["recipe"], build);
    const layer = cold.layers[0];

    expect(layer).toBeDefined();

    if (layer === undefined) {
      return;
    }

    await writeFile(join(directory, "blobs", layer.digest), "damaged");

    expect((await cachedLayer(["recipe"], build)).layers).toStrictEqual(cold.layers);
    expect(builds).toBe(2);

    const files = await readdir(join(directory, "layers"));

    for (const file of files) {
      await writeFile(join(directory, "layers", file), "invalid JSON");
    }

    expect((await cachedLayer(["recipe"], build)).diffIds).toStrictEqual(cold.diffIds);
    expect(builds).toBe(3);
    expect(sha(await readFile(join(directory, "blobs", layer.digest)))).toBe(layer.digest);
  });
});
