import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { Effect, Layer, Option, Predicate, Stream } from "effect";
import { Tar } from "effect/encoding";
import { describe, expect, it } from "vitest";
import { openEdge } from "../core/edge.ts";
import { OWNER } from "../home/object.ts";
import { openSkills, syncSkills } from "../home/skills.ts";
import { DEFAULT_SOURCE } from "../protocol/skills.ts";
import type { Fetch } from "../providers/chatgpt.ts";
import { createSkillSections, loadSkill, SKILLS_DIR } from "./skills.ts";
import type { SkillHost } from "./skills.ts";
import { openWorkspace, ROOT } from "./workspace.ts";

const ORIGIN = "https://raiden.test";

const CANARY = "ghp_canary-token-sessions-must-never-see";

const SHA = "d".repeat(40);

const edge = openEdge(Layer.empty);

const home = () => env.Home.getByName(OWNER);

const MANUAL =
  "---\nname: hello\ndescription: Says hello from a script.\n---\nRun scripts/hello.sh.\n";

const gzip = async () => {
  const tar = await edge.runPromise(
    Stream.fromIterable([
      Tar.file("top/skills/hello/SKILL.md", MANUAL),
      Tar.file("top/skills/hello/scripts/hello.sh", "echo hello\n", { mode: 0o755 }),
      Tar.file("top/skills/other/SKILL.md", "---\ndescription: Another one.\n---\n"),
    ]).pipe(Stream.pipeThroughChannel(Tar.encode()), Stream.mkUint8Array, Effect.orDie),
  );

  return new Uint8Array(
    await new Response(
      new Blob([tar]).stream().pipeThrough(new CompressionStream("gzip")),
    ).arrayBuffer(),
  );
};

const synced = async () => {
  const archive = await gzip();

  const sent: Array<string | null> = [];

  const github: Fetch = async (input, init) => {
    sent.push(new Headers(init.headers).get("authorization"));

    return input.includes("/commits/") ? new Response(SHA) : new Response(archive);
  };

  await runInDurableObject(home(), async (_, state) => {
    state.storage.sql.exec("DELETE FROM vault_secrets");
    state.storage.sql.exec(
      "INSERT INTO vault_secrets (kind, value, status, updated) VALUES ('github', ?, 'active', 0)",
      CANARY,
    );

    await edge.runPromise(
      Effect.orDie(
        syncSkills(github, env.FILES, openSkills(state.storage), DEFAULT_SOURCE, CANARY),
      ),
    );
  });

  return sent;
};

const hostOf = (state: DurableObjectState, writable = true) =>
  ({
    context: async () => home().promptContext(),
    bundle: async (key) => env.FILES.get(key).then(async (object) => object?.text()),
    workspace: openWorkspace(state.storage, fetch),
    writable: () => writable,
  }) satisfies SkillHost;

const render = async (host: SkillHost) => {
  const shown: Array<{ key: string; text: string | undefined }> = [];

  for (const section of createSkillSections(host)) {
    shown.push({ key: section.key, text: await section.render() });
  }

  return shown;
};

const textOf = (value: SqlStorageValue) =>
  value === null || Predicate.isString(value) || Predicate.isNumber(value)
    ? String(value)
    : new TextDecoder().decode(value);

const dump = (state: DurableObjectState) =>
  state.storage.sql
    .exec("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE '_cf_%'")
    .toArray()
    .flatMap((table) =>
      state.storage.sql
        .exec(`SELECT * FROM "${String(table.name)}"`)
        .toArray()
        .flatMap((row) => Object.values(row).map(textOf)),
    )
    .join("\n");

const put = async (text: string) =>
  env.Home.getByName(OWNER).fetch(
    new Request(`${ORIGIN}/api/instructions`, { method: "PUT", body: JSON.stringify({ text }) }),
  );

describe("skill tool", () => {
  it("copies the skill's folder into the workspace and returns SKILL.md", async () => {
    await synced();

    await runInDurableObject(env.Session.getByName("skills-tool"), async (_, state) => {
      const host = hostOf(state);

      await host.workspace.fs.mkdir(`${ROOT}/.git`, { recursive: true });
      await host.workspace.fs.writeFile(`${ROOT}/.git/HEAD`, "ref: refs/heads/main\n");

      const result = await loadSkill(host, Option.some({ name: "hello" }));

      expect(result.isError).toBe(false);
      expect(result.output[0]?.text).toContain("Run scripts/hello.sh.");

      const dir = `${ROOT}/${SKILLS_DIR}/hello`;

      expect(await host.workspace.fs.readFile(`${dir}/SKILL.md`, "utf8")).toBe(MANUAL);
      expect(await host.workspace.fs.readFile(`${dir}/scripts/hello.sh`, "utf8")).toBe(
        "echo hello\n",
      );
      expect((await host.workspace.fs.stat(`${dir}/scripts/hello.sh`))?.mode).toBe(0o755);
      expect(await host.workspace.fs.readFile(`${ROOT}/.git/info/exclude`, "utf8")).toBe(
        "/.raiden/\n",
      );

      await loadSkill(host, Option.some({ name: "hello" }));

      expect(await host.workspace.fs.readFile(`${ROOT}/.git/info/exclude`, "utf8")).toBe(
        "/.raiden/\n",
      );
    });
  });

  it("names the skills it has when asked for one it lacks, and waits out a ship lock", async () => {
    await synced();

    await runInDurableObject(env.Session.getByName("skills-missing"), async (_, state) => {
      expect(await loadSkill(hostOf(state), Option.some({ name: "nope" }))).toMatchObject({
        isError: true,
        output: [{ text: "There is no skill named nope. Skills: hello, other." }],
      });
      expect(await loadSkill(hostOf(state, false), Option.some({ name: "hello" }))).toMatchObject({
        isError: true,
      });
      expect(await loadSkill(hostOf(state), Option.none())).toMatchObject({ isError: true });
    });
  });
});

describe("prompt sections", () => {
  it("puts the owner's instructions before the repo's AGENTS.md, then the skills", async () => {
    await synced();
    await put("OWNER-RULE: end every reply with BANANA.");

    await runInDurableObject(env.Session.getByName("skills-order"), async (_, state) => {
      const host = hostOf(state);

      await host.workspace.fs.mkdir(ROOT, { recursive: true });
      await host.workspace.fs.writeFile(`${ROOT}/AGENTS.md`, "REPO-RULE: use pnpm.\n");

      const sections = await render(host);

      expect(sections.map((section) => section.key)).toEqual([
        "owner_instructions",
        "repo_instructions",
        "skills",
      ]);

      const prompt = sections.map((section) => section.text ?? "").join("\n");

      expect(prompt.indexOf("OWNER-RULE")).toBeGreaterThan(-1);
      expect(prompt.indexOf("OWNER-RULE")).toBeLessThan(prompt.indexOf("REPO-RULE"));
      expect(sections[2]?.text).toContain("- hello: Says hello from a script.");
    });
  });

  it("leaves a section out when there is nothing to say, and asks Home once per request", async () => {
    await put("");

    await runInDurableObject(env.Session.getByName("skills-empty"), async (_, state) => {
      let calls = 0;

      const counted = {
        ...hostOf(state),
        context: async () => {
          calls += 1;

          return home().promptContext();
        },
      } satisfies SkillHost;

      const sections = await render(counted);

      expect(sections[0]?.text).toBeUndefined();
      expect(sections[1]?.text).toBeUndefined();
      expect(calls).toBe(1);

      await render(counted);

      expect(calls).toBe(2);
    });
  });

  it("fails the Home sections when Home fails, so the harness keeps what was shown", async () => {
    await runInDurableObject(env.Session.getByName("skills-down"), async (_, state) => {
      const failing = {
        ...hostOf(state),
        context: async () => {
          throw new Error("Home is down");
        },
      } satisfies SkillHost;

      const [owner, , skills] = createSkillSections(failing);

      await expect(owner?.render()).rejects.toThrow("Home is down");
      await expect(skills?.render()).rejects.toThrow("Home is down");
    });
  });
});

describe("token isolation", () => {
  it("never hands the GitHub token to a session or the model", async () => {
    const sent = await synced();

    expect(sent).toContain(`Bearer ${CANARY}`);

    await put("Plain instructions.");

    const context = JSON.stringify(await home().promptContext());

    expect(context).not.toContain(CANARY);

    const bundles = await env.FILES.list({ prefix: "skills/" });

    for (const object of bundles.objects) {
      expect(await (await env.FILES.get(object.key))?.text()).not.toContain(CANARY);
    }

    await runInDurableObject(env.Session.getByName("skills-canary"), async (_, state) => {
      const host = hostOf(state);

      const sections = await render(host);

      const result = await loadSkill(host, Option.some({ name: "hello" }));

      const visible = [
        ...sections.map((section) => section.text ?? ""),
        ...result.output.map((part) => part.text),
      ].join("\n");

      expect(visible).toContain("hello");
      expect(visible).not.toContain(CANARY);
      expect(dump(state)).toContain("echo hello");
      expect(dump(state)).not.toContain(CANARY);
    });
  });
});
