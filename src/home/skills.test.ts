import { runInDurableObject, SELF } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { Effect, Layer, Result, Stream } from "effect";
import { Tar } from "effect/encoding";
import { describe, expect, it } from "vitest";
import { openEdge } from "../core/edge.ts";
import { DEFAULT_SOURCE, INSTRUCTIONS_BYTES } from "../protocol/skills.ts";
import type { SkillsStatus } from "../protocol/skills.ts";
import type { Fetch } from "../providers/chatgpt.ts";
import { OWNER } from "./object.ts";
import { bundleKey, openSkills, SKILLS_ROOT, syncSkills } from "./skills.ts";

const ORIGIN = "https://raiden.test";

const edge = openEdge(Layer.empty);

const failureOf = <A, E>(result: Result.Result<A, E>) =>
  Result.isFailure(result) ? result.failure : undefined;

const successOf = <A, E>(result: Result.Result<A, E>) =>
  Result.isSuccess(result) ? result.success : undefined;

const home = () => env.Home.getByName(OWNER);

type Tree = ReadonlyArray<readonly [string, string]>;

const gzip = async (files: Tree) => {
  const tar = await edge.runPromise(
    Stream.fromIterable(files.map(([path, text]) => Tar.file(`repo-top/${path}`, text))).pipe(
      Stream.pipeThroughChannel(Tar.encode()),
      Stream.mkUint8Array,
      Effect.orDie,
    ),
  );

  return new Uint8Array(
    await new Response(
      new Blob([tar]).stream().pipeThrough(new CompressionStream("gzip")),
    ).arrayBuffer(),
  );
};

const skill = (name: string, description: string) =>
  [`skills/${name}/SKILL.md`, `---\nname: ${name}\ndescription: ${description}\n---\n`] as const;

const github = (sha: string, archive: Uint8Array<ArrayBuffer>) => {
  const fetch: Fetch = async (input) =>
    input.includes("/commits/") ? new Response(sha) : new Response(archive);

  return fetch;
};

const sync = async (fetch: Fetch) =>
  runInDurableObject(home(), async (_, state) =>
    edge.runPromise(
      Effect.result(syncSkills(fetch, env.FILES, openSkills(state.storage), DEFAULT_SOURCE, null)),
    ),
  );

const indexed = async () =>
  runInDurableObject(home(), (_, state) => openSkills(state.storage).live());

const prefixes = async () =>
  (await env.FILES.list({ prefix: SKILLS_ROOT, delimiter: "/" })).delimitedPrefixes.toSorted();

const down: Fetch = () => Promise.reject(new TypeError("offline"));

const put = async (text: string) =>
  SELF.fetch(`${ORIGIN}/api/instructions`, { method: "PUT", body: JSON.stringify({ text }) });

const SHA_A = "a".repeat(40);

const SHA_B = "b".repeat(40);

const SHA_C = "c".repeat(40);

const status = async () => {
  const response = await SELF.fetch(`${ORIGIN}/api/skills`);

  const body: SkillsStatus = await response.json();

  return body;
};

describe("skills sync", () => {
  it("swaps the index to the new commit and keeps one older prefix", async () => {
    const first = await sync(
      github(SHA_A, await gzip([skill("alpha", "First."), skill("beta", "Second.")])),
    );

    expect(successOf(first)).toMatchObject({ sha: SHA_A, error: null });
    expect((await indexed())?.skills.map((each) => each.name)).toEqual(["alpha", "beta"]);

    const live = await indexed();

    const bundle = await env.FILES.get(bundleKey(live?.prefix ?? "", "alpha"));

    expect(await bundle?.json()).toMatchObject({ name: "alpha", sha: SHA_A });

    await sync(github(SHA_B, await gzip([skill("alpha", "Only one now.")])));

    expect(await indexed()).toMatchObject({
      skills: [{ name: "alpha", description: "Only one now." }],
    });
    expect(await prefixes()).toHaveLength(2);

    await sync(github(SHA_C, await gzip([skill("gamma", "Third.")])));

    const kept = await prefixes();

    expect(kept).toHaveLength(2);
    expect(kept.some((prefix) => prefix.startsWith(`${SKILLS_ROOT}${SHA_A}`))).toBe(false);
    expect((await status()).sha).toBe(SHA_C);
  });

  it("keeps the old index when a sync fails", async () => {
    await sync(github(SHA_A, await gzip([skill("alpha", "Kept.")])));

    const before = await indexed();

    const broken = await sync(github(SHA_B, new TextEncoder().encode("not a tarball")));

    expect(failureOf(broken)).toMatchObject({ status: 502 });

    const empty = await sync(github(SHA_B, await gzip([["README.md", "no skills here"]])));

    expect(failureOf(empty)).toMatchObject({ status: 422 });

    const over = await sync(
      github(
        SHA_B,
        await gzip([skill("alpha", "x"), ["skills/alpha/big", "x".repeat(1024 * 1024 + 1)]]),
      ),
    );

    expect(failureOf(over)).toMatchObject({ status: 413 });

    expect(failureOf(await sync(down))).toMatchObject({ status: 502 });
    expect(await indexed()).toEqual(before);
    expect(await home().promptContext()).toMatchObject({ skills: before });
    expect(await status()).toMatchObject({ sha: SHA_A, skills: [{ name: "alpha" }] });
  });

  it("records a failure next to the live index and clears it on the next good sync", async () => {
    await sync(github(SHA_A, await gzip([skill("alpha", "Kept.")])));

    await runInDurableObject(home(), (_, state) =>
      openSkills(state.storage).fail("GitHub said no.", 5),
    );

    expect(await status()).toMatchObject({
      sha: SHA_A,
      error: { message: "GitHub said no.", at: 5 },
      syncing: false,
    });

    await sync(github(SHA_B, await gzip([skill("alpha", "Back.")])));

    expect(await status()).toMatchObject({ sha: SHA_B, error: null });
  });

  it("refuses a malformed sync request before calling GitHub", async () => {
    const response = await SELF.fetch(`${ORIGIN}/api/skills/sync`, {
      method: "POST",
      body: JSON.stringify({ repo: "not a repo", branch: "main", folder: "../up" }),
    });

    expect(response.status).toBe(400);
  });
});

describe("instructions", () => {
  it("stores the owner's instructions and hands them to sessions", async () => {
    expect((await put("End every reply with the word BANANA.")).status).toBe(200);

    const read = await SELF.fetch(`${ORIGIN}/api/instructions`);

    expect(await read.json()).toEqual({ text: "End every reply with the word BANANA." });
    expect(await home().promptContext()).toMatchObject({
      instructions: "End every reply with the word BANANA.",
    });
  });

  it("refuses instructions over 32 KiB and keeps the saved text", async () => {
    await put("Saved.");

    expect((await put("é".repeat(INSTRUCTIONS_BYTES / 2))).status).toBe(200);
    await put("Saved.");
    expect((await put("é".repeat(INSTRUCTIONS_BYTES / 2 + 1))).status).toBe(400);
    expect(await (await SELF.fetch(`${ORIGIN}/api/instructions`)).json()).toEqual({
      text: "Saved.",
    });
  });
});
