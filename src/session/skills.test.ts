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
import { ROOT } from "./root.ts";
import { inCheckout, seedCheckout } from "../../tools/sandbox/seed.ts";
import type { Opened } from "../../tools/sandbox/seed.ts";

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

const hostOf = ({ checkout, files }: Opened, writable = true) =>
  ({
    context: async () => home().promptContext(),
    bundle: async (key) => env.FILES.get(key).then(async (object) => object?.text()),
    files,
    agents: async () => checkout.saved()?.agents ?? undefined,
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
    await seedCheckout("skills-tool");

    await inCheckout("skills-tool", async (opened) => {
      const host = hostOf(opened);

      const result = await loadSkill(host, Option.some({ name: "hello" }));

      expect(result.isError).toBe(false);
      expect(result.output[0]?.text).toContain("Run scripts/hello.sh.");

      const dir = `${ROOT}/${SKILLS_DIR}/hello`;

      expect(await opened.read(`${SKILLS_DIR}/hello/SKILL.md`)).toBe(MANUAL);
      expect(await opened.run(`${dir}/scripts/hello.sh`)).toBe("hello");

      await opened.write(`${dir}/left`, "from an earlier copy");
      await loadSkill(host, Option.some({ name: "hello" }));

      expect(await opened.run(`ls ${dir}`)).toBe("SKILL.md\nscripts");
      expect(await opened.run(`git -C ${ROOT} status --porcelain`)).toBe("");
    });
  });

  it("names the skills it has when asked for one it lacks, and waits out a pull lock", async () => {
    await synced();

    await inCheckout("skills-missing", async (opened) => {
      expect(await loadSkill(hostOf(opened), Option.some({ name: "nope" }))).toMatchObject({
        isError: true,
        output: [
          { text: "There is no skill named nope. Skills: repo-setup, automations, hello, other." },
        ],
      });
      expect(await loadSkill(hostOf(opened, false), Option.some({ name: "hello" }))).toMatchObject({
        isError: true,
      });
      expect(await loadSkill(hostOf(opened), Option.none())).toMatchObject({ isError: true });
    });
  });
});

it("advertises the automation guide with or without a project and without syncing skills", async () => {
  await inCheckout("skills-automations", async (opened) => {
    for (const projectFree of [true, false]) {
      const host = {
        ...hostOf(opened),
        projectFree,
        context: async () => ({ instructions: "", skills: null }),
      };

      const text = (await render(host)).find((section) => section.key === "skills")?.text;
      expect(text).toContain("- automations: Schedule recurring work");
      expect(text?.includes("repo-setup")).toBe(!projectFree);
      const result = await loadSkill(host, Option.some({ name: "automations" }));
      expect(result.isError).toBe(false);
      expect(result.output[0]?.text).toContain("wakeAgent");
    }
  });
});

describe("the built-in repo-setup skill", () => {
  it("is listed and loads as text when no skills are synced", async () => {
    await inCheckout("skills-built-in", async (opened) => {
      const host = {
        ...hostOf(opened),
        context: async () => ({ instructions: "", skills: null }),
      } satisfies SkillHost;

      const [, , skills] = await render(host);

      expect(skills?.text).toContain("- repo-setup: Create, repair or check");

      const loaded = await loadSkill(host, Option.some({ name: "repo-setup" }));

      expect(loaded.isError).toBe(false);
      expect(loaded.output.map((part) => part.text).join("")).toContain(".agents/setup");
    });
  });

  it("gives way to the owner's skill of the same name", async () => {
    await inCheckout("skills-own-setup", async (opened) => {
      const host = {
        ...hostOf(opened),
        context: async () => ({
          instructions: "",
          skills: { prefix: "none", skills: [{ name: "repo-setup", description: "Mine." }] },
        }),
      } satisfies SkillHost;

      const [, , skills] = await render(host);

      expect(skills?.text?.match(/- repo-setup: .*/gu)).toEqual(["- repo-setup: Mine."]);
      expect(await loadSkill(host, Option.some({ name: "repo-setup" }))).toMatchObject({
        isError: true,
        output: [{ text: expect.stringContaining("files of skill repo-setup are missing") }],
      });
    });
  });
});

describe("prompt sections", () => {
  it("puts the owner's instructions before the repo's AGENTS.md, then the skills", async () => {
    await synced();
    await put("OWNER-RULE: end every reply with BANANA.");
    await seedCheckout("skills-order");

    await inCheckout("skills-order", async (opened) => {
      const host = hostOf(opened);

      await opened.write(`${ROOT}/AGENTS.md`, "REPO-RULE: use pnpm.\n");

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

    await inCheckout("skills-empty", async (opened) => {
      let calls = 0;

      const counted = {
        ...hostOf(opened),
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
    await inCheckout("skills-down", async (opened) => {
      const failing = {
        ...hostOf(opened),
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
    await seedCheckout("skills-canary");

    const context = JSON.stringify(await home().promptContext());

    expect(context).not.toContain(CANARY);

    const bundles = await env.FILES.list({ prefix: "skills/" });

    for (const object of bundles.objects) {
      expect(await (await env.FILES.get(object.key))?.text()).not.toContain(CANARY);
    }

    await inCheckout("skills-canary", async (opened, state) => {
      const host = hostOf(opened);

      const sections = await render(host);

      const result = await loadSkill(host, Option.some({ name: "hello" }));

      const visible = [
        ...sections.map((section) => section.text ?? ""),
        ...result.output.map((part) => part.text),
      ].join("\n");

      expect(visible).toContain("hello");
      expect(visible).not.toContain(CANARY);
      expect(await opened.read(`${SKILLS_DIR}/hello/scripts/hello.sh`)).toBe("echo hello\n");
      expect(dump(state)).not.toContain(CANARY);
    });
  });
});
