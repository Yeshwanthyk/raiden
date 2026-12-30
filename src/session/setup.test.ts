import { Option } from "effect";
import { describe, expect, it } from "vitest";
import { inCheckout, seedCheckout } from "../../tools/sandbox/seed.ts";
import type { Opened } from "../../tools/sandbox/seed.ts";
import { checkoutBox } from "./box.ts";
import { drain } from "./exec.ts";
import { ROOT } from "./root.ts";
import { createSetupSection } from "./setup.ts";

const SCRIPT = `${ROOT}/.agents/setup`;

const readied = async (opened: Opened, script: string) => {
  await opened.write(SCRIPT, `#!/usr/bin/env bash\nset -euo pipefail\n${script}\n`);
  await opened.run(`chmod +x ${SCRIPT}`);
};

const setsUp = ({ checkout }: Opened) => {
  const { setup } = checkoutBox(checkout);

  return {
    due: async () => Option.getOrElse(await setup.due(), () => ""),
    run: async (id: string) => {
      const output: Array<string> = [];

      const { code } = await drain(await setup.exec(id), { output: (chunk) => output.push(chunk) });

      return { code, output: output.join("") };
    },
  };
};

const using = async (
  session: string,
  use: (opened: Opened, at: ReturnType<typeof setsUp>) => Promise<void>,
) => {
  await seedCheckout(session);
  await inCheckout(session, async (opened) => use(opened, setsUp(opened)));
};

describe("setting a checkout up", () => {
  it("asks for nothing without a script or a lockfile", async () => {
    await using("setup-none", async (opened, at) => {
      await opened.run(`rm -f ${ROOT}/*lock* ${ROOT}/.agents/setup`);

      expect(await at.due()).toBe("");
      expect(await at.run("none")).toMatchObject({
        code: 0,
        output: "[nothing to set up: no .agents/setup and no lockfile]\n",
      });
    });
  });

  it("runs the script from the checkout once, and again after a restart or a changed input", async () => {
    await using("setup-runs", async (opened, at) => {
      await readied(opened, 'echo "ran in $PWD for $RAIDEN"; echo x >> .git/raiden/ran');

      expect(await at.due()).toBe("first command in this sandbox");

      const first = await at.run("first");

      expect(first.code).toBe(0);
      expect(first.output).toContain("[setup: ./.agents/setup (first command in this sandbox)]");
      expect(first.output).toMatch(/ran in .* for 1/u);
      expect(await at.due()).toBe("");

      await opened.write(`${ROOT}/pnpm-lock.yaml`, "lockfileVersion: 9\n");

      expect(await at.due()).toBe("changed: pnpm-lock.yaml");
      expect((await at.run("second")).code).toBe(0);
      expect(await at.due()).toBe("");
      expect(await opened.run(`wc -l < ${ROOT}/.git/raiden/ran | tr -d ' '`)).toBe("2");

      await opened.checkout.save();
      await opened.checkout.destroy();

      expect(await at.due()).toBe("first command in this sandbox");
    });
  });

  it("stays due after a failure, with the script's exit code and output", async () => {
    await using("setup-fails", async (opened, at) => {
      await readied(opened, "echo no database >&2; exit 7");

      const failed = await at.run("failed");

      expect(failed.code).toBe(7);
      expect(failed.output).toContain("no database");
      expect(await at.due()).toBe("first command in this sandbox");
    });
  });

  it("says how to fix a script that is not executable", async () => {
    await using("setup-mode", async (opened, at) => {
      await opened.write(SCRIPT, "#!/usr/bin/env bash\necho hidden\n");

      const refused = await at.run("mode");

      expect(refused.code).toBe(126);
      expect(refused.output).toContain("Run chmod +x .agents/setup.");
      expect(refused.output).not.toContain("hidden");

      await opened.run(`chmod +x ${SCRIPT}`);

      expect((await at.run("fixed")).code).toBe(0);
    });
  });

  it("installs strictly from a lockfile when there is no script", async () => {
    await using("setup-lockfile", async (opened, at) => {
      await opened.run(`rm -f ${ROOT}/*lock* ${ROOT}/.agents/setup`);
      await opened.write(`${ROOT}/package-lock.json`, "{}\n");

      const ran = await at.run("install");

      expect(ran.output).toContain("[setup: npm ci (first command in this sandbox)]");
      expect(ran.code).not.toBe(0);
      expect(await at.due()).toBe("first command in this sandbox");
    });
  });

  it("names the tracked files that setup changed and leaves the owner's edits out", async () => {
    await using("setup-edits", async (opened, at) => {
      await opened.write(`${ROOT}/README.md`, "edited before setup\n");
      await opened.write(`${ROOT}/kept.txt`, "kept\n");
      await opened.run(`git -C ${ROOT} add kept.txt`);
      await readied(opened, "echo changed >> kept.txt");

      const ran = await at.run("edits");

      expect(ran.output).toContain("[setup changed tracked files: kept.txt]");
      expect(ran.code).toBe(0);
    });
  });
});

const section = (code: number | null, sets = true) =>
  createSetupSection({
    sets: () => sets,
    last: () => Option.some({ at: 0, ms: 1, code, reason: "asked for", tail: ["registry down"] }),
  }).render();

describe("the setup prompt section", () => {
  it("gives the contract, and the last result only when it failed", () => {
    expect(section(0)).toContain(".agents/setup");
    expect(section(0)).not.toContain("registry down");
    expect(section(2)).toContain("The last setup exited 2 (asked for):\nregistry down");
    expect(section(null)).toContain("stopped before it finished");
    expect(section(2, false)).toBeUndefined();
  });
});
