import { expect, it } from "vitest";
import { collectionChanges } from "./collection.ts";

const source = { server: "mail", read: "read", args: '{"inbox":"team"}', revision: "v1" };
const item = { id: "a", title: "A" };
const first = async () => ({ original: JSON.stringify({ items: [item], complete: true }) });

it("delivers separate new and changed items only after the last complete page", async () => {
  const baseline = await collectionChanges(source, null, first);
  expect(baseline.changes).toEqual([]);
  const args: Array<string> = [];

  const changed = await collectionChanges(source, baseline.checkpoint, async (request) => {
    args.push(request.args);

    const data =
      args.length === 1
        ? { items: [{ ...item, title: "A updated" }], nextCursor: "b+" }
        : { items: [{ id: "b", title: "B" }], complete: true };

    return { original: JSON.stringify(data) };
  });

  expect(args).toEqual([source.args, '{"inbox":"team","cursor":"b+"}']);
  expect(changed.changes.map((change) => change.title)).toEqual(["A updated", "B"]);

  const replay = await collectionChanges(source, changed.checkpoint, async () => ({
    original: JSON.stringify({
      items: [
        { id: "b", title: "B" },
        { ...item, title: "A updated" },
      ],
      complete: true,
    }),
  }));

  expect(replay.changes).toEqual([]);
});

it.each([
  { items: [item] },
  { items: [item, item], complete: true },
  { items: [], nextCursor: "again" },
  { items: [item], complete: true, partial: true },
])("refuses incomplete, duplicate or looping reads", async (page) => {
  await expect(
    collectionChanges(source, null, async () => ({ original: JSON.stringify(page) })),
  ).rejects.toThrow();
});
