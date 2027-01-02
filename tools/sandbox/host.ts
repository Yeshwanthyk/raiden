import { MEMO_URL } from "../../src/home/memo.ts";
import { writeFileSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { boxesIn } from "./boxes.ts";
import { DIR, GIT_ENV, serveOrigin } from "./origin.ts";
import type { Origin } from "./origin.ts";
import { SANDBOX_HOST } from "./contract.ts";

const boxes = boxesIn({
  root: join(DIR, "sandbox"),
  env: GIT_ENV,
  walls: process.env["RAIDEN_WALL"] === "1",
});

let origin: Promise<number> | undefined;

process.on("exit", boxes.stopAll);

export const sandboxes = (hooks: Origin) => async (url: URL, body: ArrayBuffer) => {
  const memo = process.env.RAIDEN_OPTMEM_TEST;

  if (memo && url.href === MEMO_URL) {
    return new Response(readFileSync(memo, "utf8"));
  }

  if (memo && url.href === "http://memo/trace") {
    mkdirSync("work/optmem", { recursive: true });
    writeFileSync("work/optmem/home.jsonl", new Uint8Array(body));

    return new Response("");
  }

  if (memo && url.href === "http://memo/run") {
    return fetch("http://127.0.0.1:8789/run", { method: "POST", body });
  }

  if (url.host !== SANDBOX_HOST) {
    return undefined;
  }

  const [, id = "", act = "", key = ""] = url.pathname.split("/");

  if (act === "destroy") {
    boxes.destroy(id);

    return new Response("");
  }

  if (act === "kill") {
    boxes.kill(id, key);

    return new Response("");
  }

  origin ??= serveOrigin(hooks);

  return new Response(boxes.run(id, key, new Uint8Array(body), await origin));
};
