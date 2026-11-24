import { describe, expect, it } from "vitest";
import { snapshotOf } from "./snapshot.ts";
import type { AxNode } from "./snapshot.ts";

const node = (
  nodeId: string,
  role: string,
  name: string,
  more: Partial<Omit<AxNode, "nodeId" | "role" | "name">> = {},
) =>
  ({
    nodeId,
    ignored: false,
    role: { value: role },
    name: { value: name },
    ...more,
  }) satisfies AxNode;

describe("snapshotOf", () => {
  it("lists the page as an indented tree with refs on interactive elements", () => {
    const taken = snapshotOf([
      node("1", "RootWebArea", "Home", { childIds: ["2", "4", "5", "7", "8", "9"] }),
      node("2", "heading", "Welcome", {
        childIds: ["3"],
        properties: [{ name: "level", value: { value: 1 } }],
      }),
      node("3", "StaticText", "Welcome"),
      node("4", "button", "Save", {
        backendDOMNodeId: 12,
        properties: [
          { name: "disabled", value: { value: true } },
          { name: "expanded", value: { value: false } },
        ],
      }),
      node("5", "generic", "", { childIds: ["6"] }),
      node("6", "link", "Docs", { backendDOMNodeId: 11 }),
      node("7", "StaticText", "Hello   there"),
      node("8", "textbox", "Email", {
        backendDOMNodeId: 13,
        value: { value: "a@b.c" },
        properties: [{ name: "required", value: { value: "true" } }],
      }),
      node("9", "button", "Hidden", { ignored: true, backendDOMNodeId: 14 }),
    ]);

    expect(taken.text).toBe(
      [
        '- RootWebArea "Home"',
        '  - heading "Welcome" [level=1]',
        '  - button "Save" [disabled] [ref=e1]',
        '  - link "Docs" [ref=e2]',
        '  - text "Hello there"',
        '  - textbox "Email" value="a@b.c" [required] [ref=e3]',
      ].join("\n"),
    );
    expect([...taken.refs]).toEqual([
      ["e1", 12],
      ["e2", 11],
      ["e3", 13],
    ]);
  });

  it("cuts a long page and says so", () => {
    const children = Array.from({ length: 600 }, (_, index) => `t${index}`);

    const taken = snapshotOf([
      node("root", "RootWebArea", "Long", { childIds: children }),
      ...children.map((id) => node(id, "StaticText", `line ${id}`)),
    ]);

    const lines = taken.text.split("\n");

    expect(lines).toHaveLength(401);
    expect(lines.at(-1)).toMatch(/^… the rest of the page was cut/u);
  });

  it("shortens long text", () => {
    const taken = snapshotOf([node("1", "StaticText", "x".repeat(300))]);

    expect(taken.text).toBe(`- text "${"x".repeat(200)}…"`);
  });

  it("says when the page has nothing accessible", () => {
    expect(snapshotOf([]).text).toBe("(the page has no accessible content)");
    expect(snapshotOf([node("1", "RootWebArea", "", { ignored: true })]).text).toBe(
      "(the page has no accessible content)",
    );
  });
});
