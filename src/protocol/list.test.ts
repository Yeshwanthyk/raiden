import { describe, expect, it } from "vitest";
import { Ui } from "../session/state.ts";
import { ORPHANED_AFTER, orphaned } from "./list.ts";
import type { Row } from "./home.ts";

const NOW = 1_800_000_000_000;

const row = (ui: Ui, rev: number, age: number) =>
  ({
    id: "orphan-1",
    repo: "acme/web",
    prompt: "Fix the flaky test",
    title: null,
    rev,
    ui,
    updated: NOW - age,
  }) satisfies Row;

describe("orphaned", () => {
  it("marks a new row that no publish reached within the window", () => {
    expect(orphaned(row(Ui.cases.new.make({}), 0, ORPHANED_AFTER + 1), NOW)).toBe(true);
  });

  it("leaves a young new row, a published row, and a running row alone", () => {
    expect(orphaned(row(Ui.cases.new.make({}), 0, ORPHANED_AFTER - 1), NOW)).toBe(false);
    expect(orphaned(row(Ui.cases.new.make({}), 1, ORPHANED_AFTER + 1), NOW)).toBe(false);
    expect(orphaned(row(Ui.cases.running_turn.make({}), 0, ORPHANED_AFTER + 1), NOW)).toBe(false);
  });
});
