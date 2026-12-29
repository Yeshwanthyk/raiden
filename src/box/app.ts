import type { Workspace } from "@cloudflare/computer";
import { Option } from "effect";
import { sha256 } from "../core/sha256.ts";
import { ROOT } from "../session/root.ts";

export const APP_ROOT = `${ROOT}/app`;

export const APP_INDEX = ["index.html"];

export const BOX_SQL_PATH = "/_box/sql";

export const BOX_CALL_PATH = "/_box/call";

export const BOX_LIVE_PATH = "/_box/live";

export const BOX_ERROR_PATH = "/_box/error";

const TYPES = new Map([
  ["html", "text/html; charset=utf-8"],
  ["js", "text/javascript; charset=utf-8"],
  ["mjs", "text/javascript; charset=utf-8"],
  ["css", "text/css; charset=utf-8"],
  ["json", "application/json"],
  ["svg", "image/svg+xml"],
  ["png", "image/png"],
  ["jpg", "image/jpeg"],
  ["jpeg", "image/jpeg"],
  ["webp", "image/webp"],
  ["ico", "image/x-icon"],
  ["txt", "text/plain; charset=utf-8"],
  ["pdf", "application/pdf"],
  ["woff2", "font/woff2"],
  ["wasm", "application/wasm"],
]);

const typeOf = (path: string) =>
  TYPES.get(/\.([^./]+)$/u.exec(path)?.[1]?.toLowerCase() ?? "") ?? "application/octet-stream";

const refuse = (message: string, status: number) => Response.json({ error: message }, { status });

const decoded = Option.liftThrowable(decodeURIComponent);

const escapes = (path: string) =>
  path.includes("\0") || path.includes("\\") || path.split("/").includes("..");

const segmentsOf = (path: string) => [
  ...path.split("/").filter((segment) => segment !== "" && segment !== "."),
  ...(path.endsWith("/") ? APP_INDEX : []),
];

type Files = Pick<Workspace["fs"], "lstat" | "readFile">;

export const appFile = async (files: Files, segments: ReadonlyArray<string>) => {
  let path = APP_ROOT;

  for (const [index, segment] of ["", ...segments].entries()) {
    path = segment === "" ? path : `${path}/${segment}`;

    const stat = await files.lstat(path).catch(() => undefined);

    if (stat === undefined || !(index === segments.length ? stat.isFile : stat.isDirectory)) {
      return Option.none();
    }
  }

  return Option.some(path);
};

export const appVersion = async (files: Files & Pick<Workspace["fs"], "find">) => {
  if (Option.isNone(await appFile(files, APP_INDEX))) {
    return "";
  }

  const found = await files.find(APP_ROOT);

  const stamps = await Promise.all(
    found.map(async ({ path }) => {
      const stat = await files.lstat(path).catch(() => undefined);

      return stat?.isFile === true ? `${path}\0${stat.size}\0${stat.mtime}` : "";
    }),
  );

  return sha256(stamps.join("\n"));
};

export const appResponse = async (files: Files, method: string, pathname: string) => {
  if (method !== "GET" && method !== "HEAD") {
    return refuse("Method not allowed.", 405);
  }

  const path = decoded(pathname);

  if (Option.isNone(path)) {
    return refuse("Bad path.", 400);
  }

  if (escapes(path.value)) {
    return refuse("The app serves only its own files.", 403);
  }

  const file = await appFile(files, segmentsOf(path.value));

  if (Option.isNone(file)) {
    return refuse("Not found.", 404);
  }

  const body = method === "HEAD" ? null : await files.readFile(file.value).catch(() => undefined);

  if (body === undefined) {
    return refuse("Not found.", 404);
  }

  return new Response(body, {
    headers: {
      "Content-Type": typeOf(file.value),
      "X-Content-Type-Options": "nosniff",
      "Cache-Control": "no-store",
    },
  });
};
