import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const bin = "work/agent-browser/node_modules/.bin/agent-browser";
const executable = process.env.AGENT_BROWSER_EXECUTABLE_PATH;

assert.ok(executable, "set AGENT_BROWSER_EXECUTABLE_PATH to the Playwright headless shell");

const home = mkdtempSync(join(tmpdir(), "ab-fixture-"));

const env = {
  HOME: home,
  PATH: process.env.PATH,
  AGENT_BROWSER_EXECUTABLE_PATH: executable,
  AGENT_BROWSER_PROXY: "http://127.0.0.1:1",
  AGENT_BROWSER_PROXY_BYPASS: "127.0.0.1,localhost",
};

const session = `eval-${process.pid}`;

let calls = 0,
  snapshots = 0,
  bytes = 0;

function cmd(...args) {
  calls++;

  return execFileSync(bin, ["--session", session, ...args], {
    env,
    encoding: "utf8",
    timeout: 45_000,
    stdio: ["ignore", "pipe", "pipe"],
  });
}

function snap() {
  const text = cmd("snapshot", "-i");
  snapshots++;
  bytes += Buffer.byteLength(text);

  return text;
}

function ref(text, label) {
  const lines = text.split("\n").filter((line) => line.includes(label));
  assert.equal(lines.length, 1, `expected one ${label}`);

  return "@" + lines[0].match(/ref=(e\d+)/u)[1];
}

function shot(name) {
  const path = `work/browser/agent-${name}.png`;
  cmd("screenshot", path);
  const bytes = readFileSync(path);
  assert.deepEqual([bytes.readUInt32BE(16), bytes.readUInt32BE(20)], [800, 600]);
}

function report(task) {
  process.stdout.write(JSON.stringify({ task, calls, snapshots, snapshotBytes: bytes }) + "\n");
  calls = 0;
  snapshots = 0;
  bytes = 0;
}

function open(path) {
  cmd("open", `http://127.0.0.1:5180${path}`);
  cmd("set", "viewport", "800", "600");
}

function assertMessages(expected) {
  const predicate = `JSON.stringify(Array.from(document.querySelectorAll('li'), el=>el.textContent)) === ${JSON.stringify(JSON.stringify(expected))}`;
  assert.equal(cmd("eval", predicate).trim(), "true");
}

function inbox() {
  open("/eval/browser/sessions.html");
  cmd("fill", ref(snap(), "Filter sessions"), "outage");
  const filtered = snap();
  assert.ok(!filtered.includes('button "Build logs"') && !filtered.includes("Docs cleanup"));
  cmd("click", ref(filtered, 'button "Preview outage"'));
  const follow = "Please check the preview logs.";
  cmd("fill", ref(snap(), "Follow-up"), follow);
  cmd("press", "Enter");
  cmd("fill", ref(snap(), "Filter sessions"), "");
  cmd("click", ref(snap(), 'button "Build logs"'));
  assertMessages(["The release build passed."]);
  cmd("click", ref(snap(), 'button "Preview outage"'));
  assertMessages(["Preview did not start after the deploy.", follow]);
  shot("inbox");
  report("inbox");
}

function reading(keyboard) {
  open("/s/reading");
  cmd(
    "wait",
    "--fn",
    "Array.from(document.querySelectorAll('button')).some(b=>/^Show [0-9]+ earlier turn/.test(b.textContent))",
  );
  const fold = ref(snap(), 'button "Show ');
  const count = () => Number(cmd("get", "count", "[data-reading-line]"));
  const before = count();

  if (keyboard) {
    const limit = Number(cmd("get", "count", ".thread *"));

    for (
      let moves = 0;
      cmd(
        "eval",
        "/^Show [0-9]+ earlier turn/.test(document.activeElement.textContent) && document.activeElement.tagName === 'BUTTON'",
      ).trim() !== "true";
      moves++
    ) {
      assert.ok(moves <= limit, "k did not reach fold");
      cmd("press", "k");
    }

    assert.equal(count(), before);
    cmd("press", "Enter");
  } else {
    cmd("click", fold);
  }

  cmd("wait", "--fn", `document.querySelectorAll('[data-reading-line]').length > ${before}`);
  assert.ok(count() > before);
  shot(keyboard ? "reading-keyboard" : "reading");
  assert.throws(
    () => cmd("click", "@e999999"),
    (error) => error.status === 1 && /Unknown ref: e999999/iu.test(error.stderr),
  );
  report(keyboard ? "reading-keyboard" : "reading");
}

try {
  mkdirSync("work/browser", { recursive: true });

  if (!process.argv.includes("--reading-only")) {
    inbox();
  }

  reading(false);
  reading(true);
} finally {
  try {
    cmd("close");
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}
