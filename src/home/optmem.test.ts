import { describe, expect, it } from "vitest";
import { sourcesOf } from "./optmem.ts";

const notes = Array.from({ length: 5 }, (_, index) => ({
  id: `stable-${index}`,
  text: `note ${index}`,
  date: "2026-12-20",
  session: "source",
  entryId: index + 1,
  corrected: index === 3,
}));

describe("OptMem provenance", () => {
  it("attributes only anchored records, not markers inside owner text or nap instructions", () => {
    const output =
      "#0 2026-12-20 see #1 and #2-3 elsewhere\nCompress memories #0-1 into one line\n  #4 2026-12-20 last";

    expect(sourcesOf(output, notes).map((ref) => ref.id)).toEqual(["stable-0", "stable-4"]);
  });
  it("attributes compressed wake and zoom to the inclusive original leaves as derived data", () => {
    const wake = sourcesOf("#0-3 summary #4 is text\nYou are awake.", notes);
    const zoom = sourcesOf("#0-1 first\n#2-3 second", notes);
    expect(wake.map((ref) => ref.id)).toEqual(notes.slice(0, 4).map((note) => note.id));
    expect(zoom.map((ref) => ref.id)).toEqual(wake.map((ref) => ref.id));
    expect(zoom[3]).toMatchObject({ via: "derived #2-3", corrected: true, entryId: 4 });
  });
});
