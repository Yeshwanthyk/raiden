import fc from "fast-check";
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { OPEN_TRACKS, TRACK_SHOWN_MS } from "../protocol/desk.ts";
import type { TrackPosted } from "../protocol/desk.ts";
import { openDesk } from "./desk.ts";
import type { DeskStore } from "./desk.ts";

const NOW = 1_800_000_000_000;

const withDesk = async (name: string, run: (desk: DeskStore) => void) =>
  runInDurableObject(env.Home.getByName(name), (_, state) => {
    run(openDesk(state.storage.sql));
  });

const posted = (key: string, rev: number, extra: Partial<TrackPosted> = {}) =>
  ({ key, title: `Track ${key}`, rev, ...extra }) satisfies TrackPosted;

describe("desk briefs", () => {
  it("shows a review even when older updates fill the activity window", async () => {
    await withDesk("desk-brief-lanes", (desk) => {
      for (let index = 0; index < 100; index++) {
        desk.brief("s", `progress-${index}`, { title: `Progress ${index}`, body: "Report" }, NOW);
      }

      desk.brief("s", "review", { title: "Read this", body: "Proof", tone: "review" }, NOW + 1);
      desk.brief("s", "risk", { title: "Check this", body: "Risk", tone: "risk" }, NOW + 2);

      const briefs = desk.view(NOW + 2).briefs;
      expect(desk.reviews()).toBe(2);

      expect(
        briefs.filter(({ tone }) => tone === "review" || tone === "risk").map(({ id }) => id),
      ).toEqual(["s:review", "s:risk"]);
      expect(briefs.filter(({ tone }) => tone === "progress")).toHaveLength(100);
    });
  });

  it("serves pending briefs in arrival order across a full review window", async () => {
    await withDesk("desk-brief-order", (desk) => {
      for (let index = 0; index < 101; index++) {
        desk.brief(
          "s",
          String(index),
          { title: String(index), body: "Report", tone: "review" },
          NOW,
        );
      }

      expect(desk.view(NOW).briefs[0]?.title).toBe("0");
      expect(desk.reviews()).toBe(100);
      desk.dismiss("s:0", NOW);
      expect(desk.reviews()).toBe(100);
      const remaining = desk.view(NOW).briefs;
      expect(remaining[0]?.title).toBe("1");
      expect(remaining.at(-1)?.title).toBe("100");
    });
  });
});

describe("desk tracks", () => {
  it("replaces a card only with a newer rev, keeping fields the update leaves out", async () => {
    await withDesk("desk-tracks-rev", (desk) => {
      const steps = [{ label: "Build", state: "now" as const }];

      expect(
        desk.track("s", "c1", posted("build", 2, { steps, note: "first", visual: 2 }), NOW),
      ).toBe("tracked");
      expect(desk.track("s", "c0", posted("build", 1, { note: "replayed" }), NOW + 1)).toBe(
        "older",
      );
      expect(desk.track("s", "c3", posted("build", 3, { status: "done" }), NOW + 2)).toBe(
        "tracked",
      );

      const [shown] = desk.view(NOW + 3).tracks;

      expect(shown).toMatchObject({
        id: "s/build",
        status: "done",
        steps,
        note: "first",
        visual: 2,
        at: NOW + 2,
        dismissed: false,
      });
      expect(desk.view(NOW + 3).events.filter((event) => event.kind === "track")).toHaveLength(1);
    });
  });

  it("refuses a new open card past the cap, but lets an open card update", async () => {
    await withDesk("desk-tracks-cap", (desk) => {
      for (const n of Array.from({ length: OPEN_TRACKS }, (_, index) => index + 1)) {
        expect(desk.track("s", `c${n}`, posted(`t${n}`, n), NOW)).toBe("tracked");
      }

      expect(desk.track("s", "c9", posted("extra", 9), NOW)).toBe("full");
      expect(desk.track("s", "c10", posted("t1", 10, { note: "still going" }), NOW)).toBe(
        "tracked",
      );
      expect(desk.track("other", "c11", posted("extra", 11), NOW)).toBe("tracked");
    });
  });

  it("hides a dismissed card and ages finished ones out, but never an open one", async () => {
    await withDesk("desk-tracks-shown", (desk) => {
      desk.track("s", "c1", posted("open", 1), NOW);
      desk.track("s", "c2", posted("done", 2, { status: "done" }), NOW);
      desk.track("s", "c3", posted("gone", 3, { status: "failed" }), NOW);

      expect(desk.dismiss("s/gone", NOW)).toBe(true);
      expect(desk.dismiss("s/gone", NOW)).toBe(false);
      expect(
        desk
          .view(NOW + 1)
          .tracks.map((each) => each.key)
          .toSorted(),
      ).toEqual(["done", "open"]);
      expect(desk.view(NOW + TRACK_SHOWN_MS + 1).tracks.map((each) => each.key)).toEqual(["open"]);
    });
  });

  it("removes briefs, tracks, and events for a deleted session only", async () => {
    await withDesk("desk-remove", (desk) => {
      desk.brief("gone", "b1", { title: "Gone", body: "bye" }, NOW);
      desk.track("gone", "t1", posted("work", 1), NOW);
      desk.asked("gone", "a1", "question?", NOW);
      desk.brief("keep", "b2", { title: "Keep", body: "stay" }, NOW);
      desk.track("keep", "t2", posted("stay", 1), NOW);

      expect(desk.remove("gone")).toBe(true);
      expect(desk.remove("gone")).toBe(false);

      const view = desk.view(NOW + 1);

      expect(view.briefs.map((each) => each.session)).toEqual(["keep"]);
      expect(view.tracks.map((each) => each.session)).toEqual(["keep"]);
      expect(view.events.every((each) => each.session === "keep")).toBe(true);
    });
  });
});

it("keeps the highest card revision and its omitted fields across replays, then deletes only that session", async () => {
  await withDesk("desk-replay", (desk) => {
    desk.track("other", "initial", posted("work", 1), NOW);
    fc.assert(
      fc.property(fc.array(fc.nat(20), { minLength: 2, maxLength: 16 }), (versions) => {
        desk.track("owner", "seed", posted("work", 1, { title: "revision 1", note: "keep" }), NOW);
        let highest = 1;

        for (const [index, version] of versions.entries()) {
          const rev = version + 1;
          expect(
            desk.track(
              "owner",
              String(index),
              posted("work", rev, { title: `revision ${rev}` }),
              NOW + index,
            ),
          ).toBe(rev > highest ? "tracked" : "older");
          highest = Math.max(rev, highest);
        }

        const current = desk.view(NOW + 20);
        expect(current.tracks.find((track) => track.id === "owner/work")).toMatchObject({
          title: `revision ${highest}`,
          note: "keep",
        });
        expect(
          current.events.filter((event) => event.session === "owner" && event.kind === "track"),
        ).toHaveLength(1);
        desk.remove("owner");
        expect(desk.view(NOW + 20).tracks.map((track) => track.id)).toEqual(["other/work"]);
      }),
      { numRuns: 40, seed: 58 },
    );
  });
});

it("withdraws only the open calls in settled trees and ignores duplicates", async () => {
  await runInDurableObject(env.Home.getByName("desk-settle-batch"), (_, state) => {
    const desk = openDesk(state.storage.sql);

    for (const id of ["one", "two", "answered", "other"]) {
      desk.asked(id, "call", "Which?", NOW);
    }

    desk.answered("answered", "call", "desk", NOW + 1);
    expect(desk.withdraw(["one", "one", "two", "answered"], NOW + 2, "settled")).toBe(true);
    expect(desk.withdraw(["one", "two"], NOW + 3, "settled")).toBe(false);
    expect(
      state.storage.sql
        .exec("SELECT session FROM desk_events WHERE kind = 'withdrawn' ORDER BY session")
        .toArray(),
    ).toStrictEqual([{ session: "one" }, { session: "two" }]);
  });
});

it("keeps guidance scoped when a crew exceeds the SQL parameter limit", async () => {
  await withDesk("crew-guidance", (desk) => {
    desk.feedback("s127", "review", "noise", "Skip routine restarts", NOW);
    desk.feedback("outside", "review", "noise", "Private note", NOW);
    const guidance = desk.guidance(Array.from({ length: 128 }, (_, i) => "s" + i));
    expect(guidance).toContain("Skip routine restarts");
    expect(guidance).not.toContain("Private note");
  });
});
