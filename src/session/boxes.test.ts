import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import type { BoxRow } from "../protocol/box.ts";
import {
  createBoxesHost,
  createBoxesSection,
  createBoxTools,
  MAX_BOXES_SECTION_CHARS,
} from "./boxes.ts";

const REPO = "acme/section";

const CUT = "cut to fit; box_list shows each Box in full";

const rowOf = (name: string, text: Partial<Pick<BoxRow, "description" | "guide">> = {}) =>
  ({
    id: `box_${crypto.randomUUID().replaceAll("-", "").slice(0, 12)}`,
    repo: REPO,
    name,
    kind: "container",
    description: "",
    setup: "",
    command: "",
    port: 5173,
    updated: 0,
    guide: "",
    projects: [],
    ...text,
  }) satisfies BoxRow;

const listing = (rows: ReadonlyArray<BoxRow>) => ({
  ...createBoxesHost(
    () => REPO,
    env,
    () => ({ kind: "session", session: "reader" }),
    () => undefined,
  ),
  list: async () => rows,
  calls: async () => ({ ok: true, calls: [] }) as const,
  pageErrors: async () => [],
});

const sectionOf = async (rows: ReadonlyArray<BoxRow>) =>
  (await createBoxesSection(listing(rows)).render()) ?? "";

const guideOf = (section: string, name: string) =>
  new RegExp(`^- ${name} .*\\n {4}guide: (g*)`, "mu").exec(section)?.[1] ?? "";

describe("the project_boxes section", () => {
  it("stays within its cap, keeps every Box it can by name, and says when it cuts", async () => {
    const rows = Array.from({ length: 12 }, (_, index) =>
      rowOf(`box-${index}`, { guide: `${index}:`.padEnd(2000, "g") }),
    );

    const section = await sectionOf(rows);

    expect(section.length).toBeLessThanOrEqual(MAX_BOXES_SECTION_CHARS);

    for (let index = 0; index < 12; index += 1) {
      expect(section).toContain(`- box-${index} (box_`);
      expect(section).toContain(`guide: ${index}:gggg`);
    }

    expect(section).toContain(CUT);

    const [list] = createBoxTools(listing(rows));

    const { output } = await list.execute();

    expect(output.map((part) => part.text).join("\n")).toContain("7:".padEnd(2000, "g"));

    const crowded = await sectionOf([
      ...rows,
      ...Array.from({ length: 48 }, (_, index) =>
        rowOf(`box-${index + 12}`, { guide: "g".repeat(2000) }),
      ),
    ]);

    expect(crowded.length).toBeLessThanOrEqual(MAX_BOXES_SECTION_CHARS);
    expect(crowded).toContain(CUT);
  });

  it("keeps short Boxes whole and gives long guides the room they leave", async () => {
    const short = Array.from({ length: 10 }, (_, index) =>
      rowOf(`short-${index}`, { description: `Short notes ${index}`, guide: `Check ${index}.` }),
    );

    const section = await sectionOf([
      ...[0, 1, 2].map((index) => rowOf(`long-${index}`, { guide: "g".repeat(2000) })),
      ...short,
    ]);

    expect(section.length).toBeLessThanOrEqual(MAX_BOXES_SECTION_CHARS);
    expect(section.length).toBeGreaterThan(5400);

    for (const box of short) {
      expect(section).toContain(
        `- ${box.name} (${box.id}) · home ${REPO} · port 5173 · ${box.description}\n    guide: ${box.guide}\n`,
      );
    }

    const guides = [0, 1, 2].map((index) => guideOf(section, `long-${index}`).length);

    expect(new Set(guides).size).toBe(1);
    expect(Math.min(...guides)).toBeGreaterThan(1000);
    expect(section).toContain(CUT);
  });

  it("drops no short Box while it still fits beside cut ones", async () => {
    const section = await sectionOf([
      ...Array.from({ length: 60 }, (_, index) => rowOf(`b${index}`)),
      rowOf("long", { guide: "g".repeat(2000) }),
    ]);

    expect(section.length).toBeLessThanOrEqual(MAX_BOXES_SECTION_CHARS);
    expect(section.match(/^- b\d+ \(box_\w+\) · home acme\/section · port 5173$/gmu)).toHaveLength(
      60,
    );
    expect(guideOf(section, "long").length).toBeGreaterThan(100);
    expect(section).toContain(CUT);
  });

  it("shows guides in full when they fit", async () => {
    const section = await sectionOf([
      rowOf("one", { guide: "a".repeat(2000) }),
      rowOf("two", { guide: "b".repeat(2000) }),
    ]);

    expect(section).toContain("a".repeat(2000));
    expect(section).toContain("b".repeat(2000));
    expect(section).not.toContain("cut to fit");
  });
});
