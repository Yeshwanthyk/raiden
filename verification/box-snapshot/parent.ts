import { Option, Schema } from "effect";
import {
  boxSnapshotOf,
  decodeBoxSnapshotDetail,
  SNAPSHOT_HOST,
} from "../../src/protocol/box-snapshot.ts";
import type { BoxSnapshotDetail } from "../../src/protocol/box-snapshot.ts";

type Check = { readonly name: string; readonly ok: boolean; readonly detail: string };

const SANDBOX = "allow-scripts allow-same-origin allow-forms allow-modals allow-popups";

const APP = window.__appOrigin ?? "";

const Counts = Schema.Struct({
  fetch: Schema.Number,
  xhr: Schema.Number,
  beacon: Schema.Number,
  storage: Schema.Number,
});

const Harness = Schema.Struct({
  source: Schema.Literal("harness"),
  type: Schema.Literal("writes"),
  counts: Counts,
});

const decodeHarness = Schema.decodeUnknownOption(Harness);

const checks: Array<Check> = [];
const events: Array<BoxSnapshotDetail> = [];

const results = document.getElementById("results");
const log = document.getElementById("log");
const frames = document.getElementById("frames");
const headline = document.getElementById("headline");

type Bound = { id: string; origin: string; source: Window | null };

const bound: Bound = {
  id: "",
  origin: "",
  source: null,
};

let writesResolve: ((counts: Option.Option<typeof Counts.Type>) => void) | undefined;

const row = (name: string, ok: boolean, detail: string) => {
  const element = document.createElement("div");
  const label = document.createElement("span");
  const detailNode = document.createElement("span");

  element.className = "row";
  element.dataset.ok = String(ok);
  label.textContent = ok ? "PASS" : "FAIL";
  detailNode.textContent = ` ${name} — ${detail}`;
  element.append(label, detailNode);

  return element;
};

const check = (name: string, ok: boolean, detail: string) => {
  checks.push({ name, ok, detail });
  results?.append(row(name, ok, detail));
};

const show = (detail: BoxSnapshotDetail) => {
  const block = document.createElement("div");
  const title = document.createElement("h3");
  const pre = document.createElement("pre");

  title.textContent = `${detail.id} · ${detail.title} · ${detail.capturedAt}`;
  pre.textContent = detail.text;
  block.append(title, pre);
  log?.append(block);
};

window.addEventListener("raiden:box-snapshot", (event) => {
  const detail = decodeBoxSnapshotDetail("detail" in event ? event.detail : undefined);

  if (Option.isNone(detail)) {
    return;
  }

  events.push(detail.value);
  show(detail.value);
});

window.addEventListener("message", (event) => {
  const detail = boxSnapshotOf(event, bound);

  if (detail !== undefined) {
    window.dispatchEvent(new CustomEvent<BoxSnapshotDetail>("raiden:box-snapshot", { detail }));

    return;
  }

  const harness = decodeHarness(event.data);

  if (Option.isSome(harness)) {
    writesResolve?.(Option.some(harness.value.counts));
  }
});

const frameOf = async (path: string, id: string) => {
  const frame = document.createElement("iframe");

  frame.sandbox.value = SANDBOX;
  frame.src = `${APP}${path}`;
  frame.width = "340";
  frame.height = "150";
  frames?.append(frame);
  await new Promise((resolve) => {
    frame.addEventListener("load", resolve, { once: true });
  });
  bound.id = id;
  bound.origin = APP;
  bound.source = frame.contentWindow;

  return frame;
};

const settle = (ms: number) =>
  new Promise((resolve) => {
    setTimeout(resolve, ms);
  });

const waitFor = async (test: () => boolean, ms: number) => {
  const end = Date.now() + ms;

  while (Date.now() < end) {
    if (test()) {
      return true;
    }

    await settle(100);
  }

  return test();
};

const ask = (frame: HTMLIFrameElement) => {
  frame.contentWindow?.postMessage({ source: SNAPSHOT_HOST, type: "snapshot" }, APP);
};

const latest = (id: string) => events.filter((each) => each.id === id).at(-1);

const bind = (frame: HTMLIFrameElement, id: string) => {
  bound.id = id;
  bound.origin = APP;
  bound.source = frame.contentWindow;
};

const writesOf = async (frame: HTMLIFrameElement) => {
  const counts = await new Promise<Option.Option<typeof Counts.Type>>((resolve) => {
    writesResolve = resolve;
    frame.contentWindow?.postMessage({ source: "harness", type: "report" }, APP);
    setTimeout(() => {
      resolve(Option.none());
    }, 3000);
  });

  writesResolve = undefined;

  return counts;
};

const run = async () => {
  const frameA = await frameOf("/app-a.html", "box_alpha");

  ask(frameA);

  await waitFor(() => latest("box_alpha") !== undefined, 8000);

  const first = latest("box_alpha");
  const early = String(first?.text ?? "");

  check(
    "captures the published app text",
    early.includes("Docs board") && early.includes("Alpha"),
    early.slice(0, 48),
  );
  check("title comes from the page", first?.title === "Notes", String(first?.title));
  check(
    "stamps the capture time",
    Number.isFinite(first?.capturedAt) &&
      (first?.capturedAt ?? 0) > 0 &&
      (first?.capturedAt ?? 0) <= Date.now(),
    String(first?.capturedAt),
  );
  check("bounded to the app page", early.length < 20_000, String(early.length));
  check("no hidden text", early.includes("HIDDEN-CONTENT") === false, "hidden node");
  check("no form values", early.includes("hunter2") === false, "input value");
  check(
    "no tokenized urls",
    early.includes("SECRET123") === false && early.includes("?raiden_preview=…") === true,
    String(early.match(/raiden_preview=\S*/u)?.[0]),
  );
  check(
    "keeps markup-looking text inert",
    early.includes('<img src=x onerror="window.__pwned=1">'),
    "literal text",
  );
  check(
    "renders stored text as text",
    window.__pwned === undefined && document.querySelector("#log img") === null,
    "no script executed",
  );

  const writes = await writesOf(frameA);

  const quiet =
    Option.isSome(writes) &&
    writes.value.fetch === 0 &&
    writes.value.xhr === 0 &&
    writes.value.beacon === 0 &&
    writes.value.storage === 0;

  check(
    "capture makes no request and writes nothing",
    quiet,
    Option.isSome(writes) ? JSON.stringify(writes.value) : "no report",
  );

  const arrived = await waitFor(
    () => (latest("box_alpha")?.text ?? "").includes("LIVE-UPDATE"),
    6000,
  );

  check(
    "follows dynamic render",
    arrived && early.includes("LIVE-UPDATE") === false,
    `${early.includes("LIVE-UPDATE")} then ${arrived}`,
  );
  check(
    "keeps the newer capture time through the throttle",
    (latest("box_alpha")?.capturedAt ?? 0) >= (first?.capturedAt ?? 0),
    `${first?.capturedAt} then ${latest("box_alpha")?.capturedAt}`,
  );

  const alphaEvents = events.filter((each) => each.id === "box_alpha").length;
  const frameB = await frameOf("/app-a2.html", "box_beta");

  ask(frameB);
  await waitFor(() => latest("box_beta") !== undefined, 6000);
  check(
    "accepts the current frame of the current box",
    latest("box_beta")?.text.includes("SECOND-FRAME") === true,
    String(latest("box_beta")?.text.slice(0, 32)),
  );
  await settle(2500);
  check(
    "drops a stale frame that keeps posting",
    events.filter((each) => each.id === "box_alpha").length === alphaEvents,
    `${events.filter((each) => each.id === "box_alpha").length - alphaEvents} stale writes`,
  );

  ask(frameB);
  await settle(400);

  const beforeOrigin = events.filter((each) => each.id === "box_beta").length;

  bound.origin = "https://elsewhere.test";
  ask(frameB);
  await settle(1500);
  check(
    "drops a message bound to another origin",
    events.filter((each) => each.id === "box_beta").length === beforeOrigin,
    "origin compared",
  );
  bound.origin = APP;

  const frameD = await frameOf("/app-empty.html", "box_empty");

  ask(frameD);
  await waitFor(() => latest("box_empty") !== undefined, 8000);
  check(
    "reports an app with no visible text",
    latest("box_empty")?.text === "",
    JSON.stringify(latest("box_empty")?.text),
  );

  bind(frameB, "box_beta");
  ask(frameB);
  await settle(500);

  const hidden = events.filter((each) => each.id === "box_beta").length;

  frameB.style.display = "none";
  await settle(400);
  ask(frameB);
  await settle(1500);
  check(
    "keeps the saved copy while the frame is hidden",
    events.filter((each) => each.id === "box_beta").length === hidden,
    "hidden frame",
  );
  frameB.style.display = "";
  await settle(400);
  ask(frameB);
  await waitFor(() => events.filter((each) => each.id === "box_beta").length > hidden, 4000);
  check(
    "captures again when the frame is visible",
    events.filter((each) => each.id === "box_beta").length > hidden,
    "visible frame",
  );

  const frameE = await frameOf("/plain.html", "box_plain");

  ask(frameE);
  await settle(2000);
  check(
    "captures nothing from a page without the bridge",
    events.every((each) => each.id !== "box_plain"),
    `${events.filter((each) => each.id === "box_plain").length} events`,
  );

  const failed = checks.filter((each) => !each.ok).length;

  document.title = failed === 0 ? `PASS ${checks.length}` : `FAIL ${failed}`;
  headline?.append(` — ${document.title}`);
  window.__verification = { checks, events, title: document.title };
};

declare global {
  interface Window {
    __appOrigin?: string;
    __pwned?: number;
    __verification?: {
      checks: ReadonlyArray<Check>;
      events: ReadonlyArray<BoxSnapshotDetail>;
      title: string;
    };
  }
}

await run();
