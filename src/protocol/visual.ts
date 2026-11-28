import { Schema } from "effect";

export const VISUAL_CHARS = 12_000;

const UNSAFE = /<\/script|<!--/iu;

export const VisualSource = Schema.String.check(
  Schema.isMaxLength(VISUAL_CHARS),
  Schema.isPattern(/^== [a-z]+/mu),
  Schema.makeFilter(
    (source: string) => !UNSAFE.test(source) || "A visual can't contain </script or <!--.",
  ),
);

export type VisualSource = typeof VisualSource.Type;

export const VisualRev = Schema.Int.check(Schema.isGreaterThan(0));

export const visualPath = (session: string, rev: number) =>
  `/api/sessions/${encodeURIComponent(session)}/visuals/${rev}`;

export const visualTitle = (source: string) => {
  const section = /^== [a-z]+(?:[ \t]+(.+))?$/mu.exec(source)?.[1]?.trim();

  const named = /^title[ \t]+(.+)$/mu.exec(source)?.[1]?.trim();

  return named ?? (section === undefined || section === "" ? "Chart" : section);
};

export const VISUAL_GUIDE = [
  `Optional chart in the viz grammar, drawn on the owner's Desk; at most ${VISUAL_CHARS} characters, no HTML. Each section starts with "== <kind> <title>". Examples:`,
  "For a Captain state preview, use a board with one card per work item. Put the state in the column and the short summary on the card. Indent key: value lines for evidence and next steps; select a card to inspect those details. This is a snapshot, not a control: selecting a card never updates a session.",
  "== board Captain snapshot\ncolumns: working | needs owner | done\n-- working\n*checks: Verify migration\n  evidence: Staging copy has 420 rows, matching the source.\n  next: Compare checksums.\n-- needs owner\n!release: Schedule cutover # waiting for a window\n  decision: Which maintenance window can we use?",
  "== board Migration, by table\ncolumns: queued | copying 2 | done\n-- copying\n*users: users\n  progress: 62%\n!orders: orders # lock wait",
  "== gantt Test run\naxis: s\nbuild: Build 0..40\ntests: Tests 90s after build",
  "== stock Queue depth\nunit: k\nmeter: depth | 0 ok | 20 slow | 50\n9:00 2\n9:20 14 # campaign",
  "== hist Latency\nunit: ms\n50 120 | 100 400 | 200 30",
  "== graph Request path\nview: flow\napi: API\ndb: Database\napi -> db: query",
  "Prefixes: + done, ! failed or blocked, * in progress.",
].join("\n\n");

export type VisualFrame = "card" | "full";

export const visualDoc = (source: string, script: string, frame: VisualFrame) =>
  [
    "<!doctype html>",
    '<html><head><meta charset="utf-8">',
    `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; font-src data:; connect-src 'none'; form-action 'none'; base-uri 'none'">`,
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    `<style>html,body{margin:0;background:transparent;color-scheme:light dark}${frame === "card" ? "html,body{overflow:hidden}" : ""}</style>`,
    "<script>",
    BRIDGE,
    "</script>",
    "</head><body>",
    '<script type="text/viz">',
    source,
    "</script>",
    "<script>",
    script,
    "</script>",
    "</body></html>",
  ].join("\n");

const BRIDGE = `(() => {
  const post = (data) => parent.postMessage(data, "*");
  const error = console.error.bind(console);
  console.error = (...args) => {
    const said = args.map(String).join(" ");
    if (said.startsWith("viz:")) post({ error: said.slice(0, 500) });
    error(...args);
  };
  addEventListener("error", (event) => post({ error: String(event.message).slice(0, 500) }));
  const size = () => post({ height: Math.ceil(document.body.getBoundingClientRect().height) });
  addEventListener("DOMContentLoaded", () => {
    new ResizeObserver(size).observe(document.body);
    size();
  });
})();`;

export const VisualMessage = Schema.Union([
  Schema.Struct({ height: Schema.Finite }),
  Schema.Struct({ error: Schema.String }),
]);

export type VisualMessage = typeof VisualMessage.Type;
