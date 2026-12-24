import { describe, expect, it } from "vitest";
import { linuxVm } from "./linux-vm.ts";

const stopped = {
  flush: { outcome: "ok", at: 1 },
  exit: { code: 0, kind: "halt", reason: "box stopped" },
} as const;

const settle = async () => {
  for (let turn = 0; turn < 20; turn += 1) {
    await Promise.resolve();
  }
};

const setup = () => {
  const log: Array<string> = [];
  const boots: Array<PromiseWithResolvers<void>> = [];
  const stops: Array<PromiseWithResolvers<void>> = [];
  const state = { deleted: false };

  const owner = linuxVm({
    boot: async () => {
      const gate = Promise.withResolvers<void>();
      const id = boots.push(gate);

      log.push(`boot ${id}`);
      await gate.promise;

      return {
        id,
        stop: async () => {
          const held = Promise.withResolvers<void>();

          stops.push(held);
          log.push(`stop ${id}`);
          await held.promise;
          log.push(`off ${id}`);

          return stopped;
        },
      };
    },
    booted: (vm) => log.push(`up ${vm.id}`),
    stopped: () => log.push("saved"),
    refused: () => (state.deleted ? "Box was deleted." : undefined),
  });

  const start = async () => {
    const wanted = owner.ensure();

    await settle();
    boots.at(-1)?.resolve();

    return wanted;
  };

  return { owner, log, boots, stops, state, start };
};

describe("Linux VM lifecycle", () => {
  it("shares one boot between callers that arrive together", async () => {
    const { owner, log, boots } = setup();
    const both = Promise.all([owner.ensure(), owner.ensure()]);

    await settle();
    boots[0]?.resolve();
    const [one, two] = await both;

    expect(one).toBe(two);
    expect(log).toStrictEqual(["boot 1", "up 1"]);
  });

  it("starts the next VM only after the old one is off", async () => {
    const { owner, log, boots, stops, start } = setup();

    await start();
    const stop = owner.stop();
    const next = owner.ensure();

    await settle();
    expect(log).toStrictEqual(["boot 1", "up 1", "stop 1"]);

    stops[0]?.resolve();
    await stop;
    await settle();
    boots[1]?.resolve();
    await next;

    expect(log).toStrictEqual(["boot 1", "up 1", "stop 1", "off 1", "saved", "boot 2", "up 2"]);
  });

  it("turns off a VM that was still starting when stop was asked", async () => {
    const { owner, log, boots, stops } = setup();
    const wanted = owner.ensure();
    const stop = owner.stop();

    await settle();
    boots[0]?.resolve();
    await wanted;
    await settle();
    stops[0]?.resolve();
    await stop;

    expect(log).toStrictEqual(["boot 1", "up 1", "stop 1", "off 1", "saved"]);
    expect(owner.running()).toBe(false);
  });

  it("does not start a VM for a deleted Box that was waiting on a stop", async () => {
    const { owner, log, stops, state, start } = setup();

    await start();
    const stop = owner.stop();
    const late = expect(owner.ensure()).rejects.toThrow("Box was deleted.");

    await settle();
    state.deleted = true;
    stops[0]?.resolve();
    await stop;
    await late;

    expect(log).not.toContain("boot 2");
  });

  it("replaces only the VM that stopped answering", async () => {
    const { owner, log, stops, start } = setup();
    const first = await start();
    const replaced = owner.replace(first);

    await settle();
    stops[0]?.resolve();
    await replaced;
    const second = await start();

    await owner.replace(first);

    expect(second.id).toBe(2);
    expect(owner.running()).toBe(true);
    expect(log.filter((line) => line.startsWith("stop"))).toStrictEqual(["stop 1"]);
  });

  it("can start again after a failed boot", async () => {
    const { owner, boots, start } = setup();
    const failed = expect(owner.ensure()).rejects.toThrow("no image");

    await settle();
    boots[0]?.reject(new Error("no image"));
    await failed;

    expect((await start()).id).toBe(2);
  });
});
