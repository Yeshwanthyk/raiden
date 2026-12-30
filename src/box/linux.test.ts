import { evictDurableObject, runInDurableObject, SELF } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { Option, Schema } from "effect";
import { describe, expect, it } from "vitest";
import { BoxRow, BoxStatus } from "../protocol/box.ts";
import { PtyError } from "unkernel/web";
import { ALPINE_BYTES, ALPINE_KEY, loadAlpine, runLinuxExec } from "./linux.ts";

const ORIGIN = "https://raiden.test";

const boxOf = Schema.decodeUnknownOption(BoxRow);

const statusOf = Schema.decodeUnknownOption(BoxStatus);

const createLinuxBox = async (repo: string, name: string) => {
  const response = await SELF.fetch(`${ORIGIN}/api/boxes`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ repo, name, kind: "linux" }),
  });

  expect(response.status).toBe(201);

  return Option.getOrThrow(boxOf(await response.json()));
};

const failing = (error: Error) => ({
  exec: () => Promise.reject(error),
  sync: async () => true,
  stop: async () => ({ code: 0, kind: "stopped", reason: "stopped" }) as const,
});

describe("Linux Box hardening", () => {
  it("rejects and evicts a corrupted same-size Alpine image in R2 cache", async () => {
    const poisoned = new Uint8Array(ALPINE_BYTES);

    poisoned[0] = 0xde;
    poisoned[1] = 0xad;
    await env.FILES.put(ALPINE_KEY, poisoned);

    await expect(loadAlpine(env.FILES)).rejects.toThrow(
      "Cached Alpine rootfs failed SHA-256 verification; removed from cache.",
    );

    expect(await env.FILES.get(ALPINE_KEY)).toBeNull();
  });

  it("rejects corrupted R2 cache and invalid timeoutMs through Box /exec", async () => {
    const created = await createLinuxBox("acme/linux-hardening", "hardened");

    const poisoned = new Uint8Array(ALPINE_BYTES);

    poisoned[0] = 0x42;
    await env.FILES.put(ALPINE_KEY, poisoned);

    const execResponse = await SELF.fetch(`${ORIGIN}/api/boxes/${created.id}/exec`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ command: "echo ok", timeoutMs: 1000 }),
    });

    expect(execResponse.status).toBe(409);
    expect(await execResponse.text()).toContain("SHA-256 verification");
    expect(await env.FILES.get(ALPINE_KEY)).toBeNull();

    const badTimeout = await SELF.fetch(`${ORIGIN}/api/boxes/${created.id}/exec`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ command: "echo ok", timeoutMs: 10 }),
    });

    expect(badTimeout.status).toBe(400);
  });

  it("reports a VM whose terminal server does not answer as unresponsive", async () => {
    const silent = await runLinuxExec(
      failing(new PtyError("ETIMEDOUT", "kwtty: no terminal server")),
      "true",
    );

    const refused = await runLinuxExec(failing(new PtyError("EPROTO", "kwtty: bad frame")), "true");

    expect(silent).toMatchObject({ ok: false, vm: "unresponsive" });
    expect(refused).toMatchObject({ ok: false, vm: "usable" });
  });

  it("keeps the end of long output", async () => {
    const outcome = await runLinuxExec(
      Object.assign(failing(new Error("unused")), {
        exec: async () => ({
          exitCode: 1,
          stdout: `first${"x".repeat(70_000)}`,
          stderr: "Error: the cause",
        }),
      }),
      "build",
    );

    expect(outcome).toMatchObject({
      ok: true,
      result: {
        output: expect.stringMatching(
          /^x+\nError: the cause\n\[first \d+ characters of output cut\]$/u,
        ),
      },
    });
  });

  it("exposes linux diagnostics in BoxStatus across eviction", async () => {
    const created = await createLinuxBox("acme/linux-status", "diag");

    const stub = env.Box.getByName(created.id);

    await runInDurableObject(stub, async (_, state) => {
      state.storage.kv.put("boxKind", "linux");
      state.storage.kv.put("linuxLastFlush", {
        outcome: "unconfirmed",
        at: 1_700_000_000_000,
        detail: "vm.sync did not confirm within 5000 ms",
      });
    });

    await evictDurableObject(stub);

    const statusResponse = await SELF.fetch(`${ORIGIN}/api/boxes/${created.id}/status`);

    expect(statusResponse.status).toBe(200);

    const status = Option.getOrThrow(statusOf(await statusResponse.json()));

    expect(status.running).toBe(false);
    expect(status.linux?.generation).toBe(0);
    expect(status.linux?.lastFlush).toStrictEqual({
      outcome: "unconfirmed",
      at: 1_700_000_000_000,
      detail: "vm.sync did not confirm within 5000 ms",
    });
  });
});
