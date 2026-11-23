import { Effect, Layer, Result, Stream } from "effect";
import { Tar } from "effect/encoding";
import { describe, expect, it } from "vitest";
import { openEdge } from "../core/edge.ts";
import type { Fetch } from "../providers/chatgpt.ts";
import { LIMITS } from "./collect.ts";
import { headSha, readSkills, tarball } from "./source.ts";

const edge = openEdge(Layer.empty);

const failureOf = <A, E>(result: Result.Result<A, E>) =>
  Result.isFailure(result) ? result.failure : undefined;

const successOf = <A, E>(result: Result.Result<A, E>) =>
  Result.isSuccess(result) ? result.success : undefined;

const settle = <A, E>(effect: Effect.Effect<A, E>) => edge.runPromise(Effect.result(effect));

const SHA = "a".repeat(40);

const gzip = async (files: ReadonlyArray<readonly [string, string, number?]>) => {
  const tar = await edge.runPromise(
    Stream.fromIterable(
      files.map(([path, text, mode]) => Tar.file(`owner-repo-abc/${path}`, text, { mode })),
    ).pipe(Stream.pipeThroughChannel(Tar.encode()), Stream.mkUint8Array, Effect.orDie),
  );

  return new Uint8Array(
    await new Response(
      new Blob([tar]).stream().pipeThrough(new CompressionStream("gzip")),
    ).arrayBuffer(),
  );
};

const streamOf = (bytes: Uint8Array<ArrayBuffer>) => new Blob([bytes]).stream();

const strange: Fetch = async () => new Response("not a sha");

const SKILL = "---\nname: demo\ndescription: Demo skill.\n---\nRun ./scripts/go.sh\n";

describe("readSkills", () => {
  it("reads skills out of a gzipped tarball", async () => {
    const archive = await gzip([
      ["skills/demo/SKILL.md", SKILL],
      ["skills/demo/scripts/go.sh", "echo go\n", 0o755],
      ["README.md", "outside"],
    ]);

    const read = await settle(readSkills(streamOf(archive), "skills/"));

    expect(Result.isSuccess(read)).toBe(true);

    if (Result.isSuccess(read)) {
      expect(read.success.skills).toHaveLength(1);
      expect(read.success.skills[0]?.files.map((file) => [file.path, file.mode])).toEqual([
        ["SKILL.md", 0o644],
        ["scripts/go.sh", 0o755],
      ]);
    }
  });

  it("refuses a tarball over the compressed bound with 413", async () => {
    const archive = await gzip([["skills/demo/SKILL.md", SKILL]]);

    const read = await settle(readSkills(streamOf(archive), "skills/", LIMITS, 16));

    expect(failureOf(read)).toMatchObject({
      status: 413,
      message: expect.stringContaining("over"),
    });
  });

  it("refuses before reading a file over the per-file bound", async () => {
    const archive = await gzip([
      ["skills/demo/SKILL.md", SKILL],
      ["skills/demo/big.bin", "x".repeat(4096)],
    ]);

    const read = await settle(
      readSkills(streamOf(archive), "skills/", { ...LIMITS, fileBytes: 1024 }),
    );

    expect(failureOf(read)).toMatchObject({
      status: 413,
      message: expect.stringContaining("skills/demo/big.bin"),
    });
  });

  it("refuses more files or bytes than the bounds allow", async () => {
    const archive = await gzip([
      ["skills/a/SKILL.md", SKILL],
      ["skills/b/SKILL.md", SKILL],
      ["skills/c/SKILL.md", SKILL],
    ]);

    expect(
      failureOf(await settle(readSkills(streamOf(archive), "skills/", { ...LIMITS, files: 2 }))),
    ).toMatchObject({ status: 413 });
    expect(
      failureOf(await settle(readSkills(streamOf(archive), "skills/", { ...LIMITS, bytes: 100 }))),
    ).toMatchObject({ status: 413 });
  });

  it("refuses bytes that are not a tar.gz", async () => {
    const read = await settle(
      readSkills(streamOf(new TextEncoder().encode("not gzip at all")), "skills/"),
    );

    expect(failureOf(read)).toMatchObject({
      status: 502,
      message: "The tarball is not a readable tar.gz.",
    });
  });
});

describe("GitHub source", () => {
  const seen: Array<{ url: string; authorization: string | null }> = [];

  const github: Fetch = async (input, init) => {
    seen.push({ url: input, authorization: new Headers(init.headers).get("authorization") });

    if (input.endsWith("/commits/main")) {
      return new Response(SHA);
    }

    if (input.endsWith("/commits/gone")) {
      return new Response("", { status: 404 });
    }

    return input.endsWith(`/tarball/${SHA}`)
      ? new Response(await gzip([["skills/demo/SKILL.md", SKILL]]))
      : new Response("", { status: 500 });
  };

  it("resolves the branch head and sends the token only when there is one", async () => {
    seen.length = 0;

    expect(successOf(await settle(headSha(github, "owner/repo", "main", "tok")))).toBe(SHA);
    expect(successOf(await settle(headSha(github, "owner/repo", "main", null)))).toBe(SHA);
    expect(seen.map((each) => each.authorization)).toEqual(["Bearer tok", null]);
  });

  it("answers 404 for a missing branch and 502 for a strange head", async () => {
    expect(failureOf(await settle(headSha(github, "owner/repo", "gone", null)))).toMatchObject({
      status: 404,
    });

    expect(failureOf(await settle(headSha(strange, "owner/repo", "main", null)))).toMatchObject({
      status: 502,
    });
  });

  it("streams the tarball for a commit", async () => {
    const body = await settle(tarball(github, "owner/repo", SHA, null));

    expect(Result.isSuccess(body)).toBe(true);

    if (Result.isSuccess(body)) {
      const read = await settle(readSkills(body.success, "skills"));

      expect(successOf(read)).toMatchObject({ skills: [{ name: "demo" }] });
    }
  });
});
