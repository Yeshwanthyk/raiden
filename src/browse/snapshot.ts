import { Schema } from "effect";

const MAX_LINES = 400;

const MAX_CHARS = 24_000;

const TEXT_CHARS = 200;

const CUT = "… the rest of the page was cut; scroll, or snapshot after narrowing the page.";

const Value = Schema.Struct({
  value: Schema.optional(Schema.Union([Schema.String, Schema.Number, Schema.Boolean])),
});

export const AxNode = Schema.Struct({
  nodeId: Schema.String,
  ignored: Schema.Boolean,
  role: Schema.optional(Value),
  name: Schema.optional(Value),
  value: Schema.optional(Value),
  childIds: Schema.optional(Schema.Array(Schema.String)),
  backendDOMNodeId: Schema.optional(Schema.Number),
  properties: Schema.optional(Schema.Array(Schema.Struct({ name: Schema.String, value: Value }))),
});

export type AxNode = typeof AxNode.Type;

export const AxTree = Schema.Struct({ nodes: Schema.Array(AxNode) });

const INTERACTIVE: ReadonlySet<string> = new Set([
  "button",
  "link",
  "textbox",
  "searchbox",
  "checkbox",
  "radio",
  "combobox",
  "listbox",
  "option",
  "menuitem",
  "menuitemcheckbox",
  "menuitemradio",
  "tab",
  "switch",
  "slider",
  "spinbutton",
  "treeitem",
]);

const HIDDEN: ReadonlySet<string> = new Set([
  "none",
  "generic",
  "presentation",
  "InlineTextBox",
  "LineBreak",
  "Ignored",
]);

const FLAGS = ["checked", "disabled", "expanded", "selected", "required", "level"] as const;

const said = (value: typeof Value.Type | undefined) =>
  value?.value === undefined ? "" : String(value.value).replaceAll(/\s+/gu, " ").trim();

const quoted = (text: string) =>
  JSON.stringify(text.length > TEXT_CHARS ? `${text.slice(0, TEXT_CHARS)}…` : text);

const flagsOf = (node: AxNode) =>
  FLAGS.flatMap((flag) => {
    const found = node.properties?.find((property) => property.name === flag)?.value.value;

    return found === undefined || found === false || found === "false"
      ? []
      : [found === true || found === "true" ? `[${flag}]` : `[${flag}=${String(found)}]`];
  });

export type Snapshot = {
  readonly text: string;
  readonly refs: ReadonlyMap<string, number>;
};

export const snapshotOf = (nodes: ReadonlyArray<AxNode>) => {
  const byId = new Map(nodes.map((node) => [node.nodeId, node]));

  const refs = new Map<string, number>();

  const lines: Array<string> = [];

  const cut = { happened: false };

  const visit = (id: string, depth: number, parentName: string) => {
    const node = byId.get(id);

    if (node === undefined) {
      return;
    }

    if (lines.length >= MAX_LINES) {
      cut.happened = true;

      return;
    }

    const role = said(node.role);

    const name = said(node.name);

    const shown =
      !node.ignored &&
      !HIDDEN.has(role) &&
      !(role === "StaticText" && (name === "" || name === parentName));

    if (shown) {
      const ref =
        INTERACTIVE.has(role) && node.backendDOMNodeId !== undefined
          ? `e${refs.size + 1}`
          : undefined;

      if (ref !== undefined && node.backendDOMNodeId !== undefined) {
        refs.set(ref, node.backendDOMNodeId);
      }

      const value = said(node.value);

      const parts = [
        role === "StaticText" ? "text" : role,
        ...(name === "" || role === "StaticText" ? [] : [quoted(name)]),
        ...(role === "StaticText" ? [quoted(name)] : []),
        ...(value === "" ? [] : [`value=${quoted(value)}`]),
        ...flagsOf(node),
        ...(ref === undefined ? [] : [`[ref=${ref}]`]),
      ];

      lines.push(`${"  ".repeat(depth)}- ${parts.join(" ")}`);
    }

    for (const child of node.childIds ?? []) {
      visit(child, shown ? depth + 1 : depth, shown ? name : parentName);
    }
  };

  const root = nodes[0];

  if (root !== undefined) {
    visit(root.nodeId, 0, "");
  }

  const joined = lines.join("\n");

  const text =
    joined.length > MAX_CHARS || cut.happened ? `${joined.slice(0, MAX_CHARS)}\n${CUT}` : joined;

  return {
    text: text === "" ? "(the page has no accessible content)" : text,
    refs,
  } satisfies Snapshot;
};
