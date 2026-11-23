import { Effect, Predicate, Schema, Stream } from "effect";
import { Tar } from "effect/encoding";
import { collect, folderPath, LIMITS } from "./collect.ts";
import type { Entry, Limits } from "./collect.ts";
import type { Fetch } from "../providers/chatgpt.ts";

export const TARBALL_BYTES = 64 * 1024 * 1024;

export class SyncRefused extends Schema.TaggedError<SyncRefused>()("SyncRefused", {
  message: Schema.String,
  status: Schema.Number,
}) {}

const refuse = (message: string, status = 502) => new SyncRefused({ message, status });

const headers = (token: string | null, accept: string) => {
  const sent = new Headers({
    accept,
    "user-agent": "raiden",
    "x-github-api-version": "2022-11-28",
  });

  if (token !== null) {
    sent.set("authorization", `Bearer ${token}`);
  }

  return sent;
};

const SHA = /^[0-9a-f]{40}$/u;

export const headSha = (fetch: Fetch, repo: string, branch: string, token: string | null) =>
  Effect.gen(function* () {
    const response = yield* Effect.tryPromise({
      try: async () =>
        fetch(`https://api.github.com/repos/${repo}/commits/${encodeURIComponent(branch)}`, {
          headers: headers(token, "application/vnd.github.sha"),
        }),
      catch: () => refuse("GitHub is unreachable."),
    });

    const text = yield* Effect.tryPromise({
      try: async () => response.text(),
      catch: () => refuse("GitHub's answer was cut off."),
    });

    if (response.status === 404 || response.status === 422) {
      return yield* refuse(`GitHub has no branch ${branch} in ${repo} that raiden can see.`, 404);
    }

    if (!response.ok || !SHA.test(text.trim())) {
      return yield* refuse(`GitHub answered ${response.status} for ${repo}@${branch}.`);
    }

    return text.trim();
  });

export const tarball = (fetch: Fetch, repo: string, sha: string, token: string | null) =>
  Effect.gen(function* () {
    const response = yield* Effect.tryPromise({
      try: async () =>
        fetch(`https://api.github.com/repos/${repo}/tarball/${sha}`, {
          headers: headers(token, "application/vnd.github+json"),
        }),
      catch: () => refuse("GitHub is unreachable."),
    });

    if (!response.ok || response.body === null) {
      return yield* refuse(`GitHub answered ${response.status} for the tarball of ${repo}.`);
    }

    return response.body;
  });

const insideFolder = (path: string, folder: string) => {
  const segments = path.split("/").slice(1);

  const within = folder === "" ? [] : folder.split("/");

  return (
    segments.length > within.length + 1 &&
    within.every((segment, index) => segments[index] === segment)
  );
};

export const readSkills = (
  gzip: ReadableStream<unknown>,
  folder: string,
  limits: Limits = LIMITS,
  compressed = TARBALL_BYTES,
) =>
  Effect.gen(function* () {
    const root = folderPath(folder);

    const entries: Array<Entry> = [];

    let read = 0;

    let kept = 0;

    let over = false;

    const counter = new TransformStream<unknown, Uint8Array<ArrayBuffer>>({
      transform: (chunk, controller) => {
        if (!Predicate.isUint8Array(chunk)) {
          controller.error(new TypeError("not bytes"));

          return;
        }

        read += chunk.length;
        over = read > compressed;

        if (over) {
          controller.error(new RangeError("over"));
        } else {
          controller.enqueue(new Uint8Array(chunk));
        }
      },
    });

    const unzipped = Stream.fromReadableStream({
      evaluate: () => gzip.pipeThrough(counter).pipeThrough(new DecompressionStream("gzip")),
      onError: () =>
        over
          ? refuse(`The repository's tarball is over ${compressed / 1024 / 1024} MiB.`, 413)
          : refuse("The tarball is not a readable tar.gz."),
    });

    yield* unzipped.pipe(
      Stream.pipeThroughChannel(Tar.decode()),
      Stream.mapError((error) =>
        Tar.isTarError(error) ? refuse("The tarball is not a readable tar.gz.") : error,
      ),
      Stream.runForEach((entry) =>
        Effect.gen(function* () {
          if (entry.header.type !== "File" || !insideFolder(entry.header.path, root)) {
            return;
          }

          const path = entry.header.path.split("/").slice(1).join("/");

          kept += entry.header.size;

          if (entry.header.size > limits.fileBytes) {
            return yield* refuse(`${path} is over ${limits.fileBytes / 1024 / 1024} MiB.`, 413);
          }

          if (kept > limits.bytes || entries.length >= limits.files) {
            return yield* refuse(
              `${root || "The repository"} holds more than ${limits.files} files or ${limits.bytes / 1024 / 1024} MiB.`,
              413,
            );
          }

          const bytes = yield* Stream.mkUint8Array(entry.body).pipe(
            Effect.mapError(() => refuse("The tarball is not a readable tar.gz.")),
          );

          entries.push({ path: entry.header.path, mode: entry.header.mode, bytes });
        }),
      ),
    );

    const collected = collect(entries, root, limits);

    return collected.ok ? collected : yield* refuse(collected.reason, 413);
  });
