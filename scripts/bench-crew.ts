import assert from "node:assert/strict";
import type { Row, SessionKind } from "../src/protocol/home.ts";
import { crewOf, crewSpend, initialRows, merge, threadsOf } from "../src/protocol/list.ts";
import { Ui } from "../src/session/state.ts";

const workspace = (captains: number, threads: number) => {
  const rows = new Map<string, Row>();

  const add = (id: string, kind: SessionKind, parent: string | null) => {
    rows.set(id, {
      id,
      kind,
      parent,
      repo: null,
      title: id,
      prompt: "Review",
      rev: 1,
      ui: Ui.cases.ready.make({}),
      updated: rows.size,
      spend: { dollars: 0.01, tokens: 100, estimated: false },
    });
  };

  for (let i = 0; i < captains; i++) {
    const root = "captain-" + i;
    add(root, "captain", null);

    for (let j = 0; j < threads; j++) {
      const thread = root + "-" + j;
      add(thread, "session", root);

      for (let k = 0; k < 3; k++) {
        add(thread + "-" + k, "subagent", thread);
      }
    }
  }

  return rows;
};

const run = (captains: number, threads: number) => {
  const source = workspace(captains, threads);
  const samples = [];

  for (let i = 0; i < 12; i++) {
    const rows = new Map(source);
    const start = performance.now();

    const results = Array.from({ length: captains }, (_, index) => {
      const id = "captain-" + index;

      return [crewOf(rows, id).length, threadsOf(rows, id).length];
    });

    const tokens = crewSpend(rows, "captain-0")?.tokens;
    const elapsed = performance.now() - start;

    for (const counts of results) {
      assert.deepEqual(counts, [threads * 4, threads]);
    }

    assert.equal(tokens, (1 + threads * 4) * 100);

    if (i > 2) {
      samples.push(elapsed);
    }
  }

  samples.sort((a, b) => a - b);
  console.log({
    rows: source.size,
    runs: samples.length,
    errors: 0,
    medianMs: samples[4],
    minMs: samples[0],
    maxMs: samples.at(-1),
  });
};

run(2, 5);

run(20, 50);

if (process.argv.includes("--compare")) {
  const listing = [...workspace(50, 50).values()];
  const previous = [];
  const current = [];

  for (let i = 0; i < 7; i++) {
    const start = performance.now();
    const original = listing.reduce(merge, new Map<string, Row>());
    const middle = performance.now();
    const next = initialRows(listing);
    const end = performance.now();
    assert.deepEqual(next, original);
    previous.push(middle - start);
    current.push(end - middle);
  }

  console.log({
    listing: listing.length,
    runs: previous.length,
    errors: 0,
    previousMedianMs: previous.sort((a, b) => a - b)[3],
    currentMedianMs: current.sort((a, b) => a - b)[3],
  });
}
