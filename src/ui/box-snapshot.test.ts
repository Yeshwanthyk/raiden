import { describe, expect, it } from "vitest";
import type { BoxSnapshotDetail } from "../protocol/box-snapshot.ts";
import { snapshotQueue } from "./box-snapshot.ts";

const detail = (id: string, text: string, capturedAt: number) =>
  ({ id, title: "Notes", text, capturedAt }) satisfies BoxSnapshotDetail;

const clock = () => {
  let at = 1000;

  const timers = new Map<number, { run: () => void; wait: number }>();

  let next = 0;

  return {
    now: () => at,
    schedule: (run: () => void, wait: number) => {
      next += 1;
      timers.set(next, { run, wait });

      return next;
    },
    cancel: (handle: number) => {
      timers.delete(handle);
    },
    advance: (ms: number) => {
      at += ms;

      for (const [handle, timer] of Array.from(timers)) {
        timers.delete(handle);
        timer.run();
      }
    },
    pending: () => timers.size,
  };
};

const collect = () => {
  const published: Array<BoxSnapshotDetail> = [];

  return { published, publish: (each: BoxSnapshotDetail) => published.push(each) };
};

describe("box snapshot queue", () => {
  it("publishes the newest capture once the interval has passed", () => {
    const time = clock();
    const { published, publish } = collect();
    const queue = snapshotQueue(publish, time.schedule, time.cancel, time.now);

    queue.push(detail("box_one", "first", 1000));
    expect(published).toHaveLength(1);

    for (const text of ["second", "third"]) {
      queue.push(detail("box_one", text, 1100));
    }

    expect(published).toHaveLength(1);
    expect(time.pending()).toBe(1);

    time.advance(1500);
    expect(published.map((each) => each.text)).toStrictEqual(["first", "third"]);
    expect(published[1]?.capturedAt).toBe(1100);
  });

  it("keeps the newest queued text when the screen goes away", () => {
    const time = clock();
    const { published, publish } = collect();
    const queue = snapshotQueue(publish, time.schedule, time.cancel, time.now);

    for (const [text, at] of [
      ["first", 1000],
      ["second", 1100],
    ] as const) {
      queue.push(detail("box_one", text, at));
    }

    queue.flush();
    queue.close();

    expect(published.map((each) => each.text)).toStrictEqual(["first", "second"]);
    expect(published[1]?.capturedAt).toBe(1100);
    expect(time.pending()).toBe(0);
  });

  it("never relabels a queued capture with another Box", () => {
    const time = clock();
    const { published, publish } = collect();
    const queue = snapshotQueue(publish, time.schedule, time.cancel, time.now);

    for (const [id, text, at] of [
      ["box_one", "first", 1000],
      ["box_two", "second", 1100],
    ] as const) {
      queue.push(detail(id, text, at));
    }

    queue.flush();

    expect(published.map((each) => each.id)).toStrictEqual(["box_one", "box_two"]);
    expect(published[1]).toStrictEqual({
      id: "box_two",
      title: "Notes",
      text: "second",
      capturedAt: 1100,
    });
  });
});
