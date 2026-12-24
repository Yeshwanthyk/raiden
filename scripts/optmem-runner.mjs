import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { runMemo } from "../src/home/memo.ts";

let server;

const local = {
  images: { app: "local" },
  get running() {
    return server !== undefined;
  },
  start({ enableInternet, entrypoint }) {
    assert.equal(enableInternet, false);
    const [executable, ...argv] = entrypoint;
    server = spawn(executable, argv, { stdio: "inherit" });
  },
  setInactivityTimeout(ms) {
    assert.ok(ms > 0);
  },
  getTcpPort(port) {
    return {
      fetch: async (url, init) => fetch(`http://127.0.0.1:${port}${new URL(url).pathname}`, init),
    };
  },
};

const notes = Array.from({ length: 97 }, (_, i) => ({
  date: "2026-12-20",
  text: `Synthetic leaf ${i} ${"x".repeat(220)}`,
}));

try {
  const pending = await runMemo(local, { argv: ["wake"], notes, log: null, tree: {} });
  assert.equal(pending.ok, false);
  assert.match(pending.output, /Cannot wake:.*#0-1/u);

  const nap = await runMemo(local, {
    argv: ["nap", "0-1", "First pair"],
    notes: [],
    log: pending.log,
    tree: pending.tree,
  });

  assert.ok(nap.ok);
  const snapshot = { log: nap.log, tree: nap.tree, notes: [] };
  const first = await runMemo(local, { ...snapshot, argv: ["wake"] });
  assert.match(first.output, /^#0-1 First pair$/mu);
  assert.match(first.output, /Not awake yet/u);
  const second = await runMemo(local, { ...snapshot, argv: ["wake", "2"] });
  assert.match(second.output, /Synthetic leaf 96/u);
  const zoom = await runMemo(local, { ...snapshot, argv: ["zoom", "0-1"] });
  assert.match(zoom.output, /Synthetic leaf 0/u);
  assert.match(zoom.output, /Synthetic leaf 1/u);
  assert.equal(server.exitCode, null);
  console.log(
    "Production entrypoint: 97 synthetic notes, blocked wake, nap, paged wake and zoom passed.",
  );

  const vitest = spawn(
    "node_modules/.bin/vitest",
    ["run", "--project", "contract", "src/session/session.test.ts", "-t", "OptMem"],
    { stdio: "inherit" },
  );

  const [exit] = await once(vitest, "exit");
  assert.equal(exit, 0);
} finally {
  server?.kill();
}
