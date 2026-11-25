import { randomUUID } from "node:crypto";
import { Effect, Option, Schema } from "effect";
import { Argument, Command, Flag } from "effect/cli";
import {
  changes,
  createSession,
  decodeFrame,
  decodeListFrame,
  interrupt as interruptSession,
  listSessions,
  listUrl,
  liveUrl,
  modelsStatus,
  previewLink,
  retryClone,
  sandboxAction,
  sandboxStatus,
  setModel,
  settle as settleSession,
  ship as shipSession,
  submit,
} from "../src/protocol/client.ts";
import type { Endpoint, Origin } from "../src/protocol/client.ts";
import { transcript } from "../src/protocol/conversation.ts";
import type { Line, Transcript } from "../src/protocol/conversation.ts";
import { ListFrame, SessionId } from "../src/protocol/home.ts";
import { Repo } from "../src/protocol/repo.ts";
import type { Row } from "../src/protocol/home.ts";
import { advance } from "../src/protocol/live.ts";
import type { Held } from "../src/protocol/live.ts";
import type { View } from "../src/protocol/session.ts";
import {
  AgentDoc,
  DEFAULT_MODEL,
  Effort,
  modelNamed,
  unmatched,
  nameOf,
  OFFER,
  unlocked,
} from "../src/providers/contract.ts";
import type { ModelChoice } from "../src/providers/contract.ts";
import { Ui } from "../src/session/state.ts";
import { failure, served } from "./client.ts";
import { bold, connect, dim, green, json, launch, output, readStdin, red, say } from "./common.ts";

export { Ui };

const repoSchema = Schema.decodeUnknownOption(Repo);

const sessionIdSchema = Schema.decodeUnknownOption(SessionId);

const agentDocOf = Schema.decodeUnknownOption(
  Schema.Struct({ docs: Schema.Struct({ "pi.agent": Schema.optional(AgentDoc) }) }),
);

const usage = (message: string, command: string) =>
  failure("usage", message, `raiden ${command} --help`, 2);

export const normalizeRepo = (input: string, command: string) => {
  const value = input.startsWith("https://github.com/")
    ? input
        .slice(19)
        .replace(/\.git$/u, "")
        .replace(/\/$/u, "")
    : input;

  return Option.match(repoSchema(value), {
    onNone: () =>
      Effect.fail(usage("Expected owner/repo or https://github.com/owner/repo", command)),
    onSome: Effect.succeed,
  });
};

const EFFORTS = Effort.literals;

const DEFAULT_NAME = `${DEFAULT_MODEL.provider}/${DEFAULT_MODEL.id}`;

export const parseModel = (
  spec: string,
  command: string,
  effort: Option.Option<Effort> = Option.none(),
) => {
  const named = modelNamed(spec);

  if (named.ok) {
    const choice = Option.match(effort, {
      onNone: () => named.choice,
      onSome: (asked) => ({ ...named.choice, effort: asked }),
    }) satisfies ModelChoice;

    const misfit = unmatched(choice);

    return misfit === undefined ? Effect.succeed(choice) : Effect.fail(usage(misfit, command));
  }

  return Effect.fail(
    named.choices.length === 0
      ? failure("usage", named.reason, "raiden models", 2)
      : usage(named.reason, command),
  );
};

export const short = (id: string) => (id.length > 10 ? id.slice(0, 8) : id);

const ago = (ms: number) => {
  const seconds = Math.max(0, (Date.now() - ms) / 1000);

  if (seconds < 60) {
    return "now";
  }

  if (seconds < 3600) {
    return `${Math.floor(seconds / 60)}m ago`;
  }

  if (seconds < 86_400) {
    return `${Math.floor(seconds / 3600)}h ago`;
  }

  return `${Math.floor(seconds / 86_400)}d ago`;
};

const table = (rows: ReadonlyArray<ReadonlyArray<string>>) => {
  const widths = rows[0]?.map((_, column) =>
    Math.max(...rows.map((row) => (row[column] ?? "").length)),
  );

  return rows
    .map((row) =>
      row
        .map((cell, column) =>
          column === row.length - 1 ? cell : cell.padEnd(widths?.[column] ?? 0),
        )
        .join("  ")
        .trimEnd(),
    )
    .join("\n");
};

export const uiState = (row: Row) =>
  Ui.match(row.ui, {
    new: () => "new",
    cloning: () => "cloning",
    ready: () => (row.settled === true ? "settled" : "ready"),
    running_turn: () => "working",
    running_command: ({ command }) => `exec: ${command.slice(0, 24)}`,
    settled: () => (row.settled === true ? "settled" : "idle"),
    waiting: () => "waiting on you",
    shipping: () => "shipping",
    pr_open: ({ number, merged }) => {
      const pr = merged === true ? `pr #${number} merged` : `pr #${number}`;

      return row.settled === true ? `${pr} · settled` : pr;
    },
    pulled: ({ machine }) => `pulled (${machine})`,
    resuming: () => "resuming",
    error: ({ cause }) => `error (${cause})`,
    deleted: () => "deleted",
  });

export const matchRows = (
  sessions: ReadonlyArray<Row>,
  inputs: ReadonlyArray<string>,
  command: string,
) =>
  Effect.forEach(inputs, (input) => {
    if (Option.isNone(sessionIdSchema(input))) {
      return Effect.fail(usage(`Invalid session id: ${input}`, command));
    }

    const exact = sessions.find((row) => row.id === input);

    if (exact !== undefined) {
      return Effect.succeed(exact);
    }

    if (input.length < 4) {
      return Effect.fail(usage("Use a full session id or at least 4 prefix characters", command));
    }

    const found = sessions.filter((row) => row.id.startsWith(input));

    const [only, ...more] = found;

    if (only === undefined) {
      return Effect.fail(failure("not_found", `No session starts with ${input}`, "raiden ls"));
    }

    if (more.length > 0) {
      return Effect.fail(
        failure("ambiguous", `${found.length} sessions start with ${input}`, "raiden ls"),
      );
    }

    return Effect.succeed(only);
  });

const resolveRows = (from: Origin, inputs: ReadonlyArray<string>, command: string) =>
  Effect.gen(function* () {
    const listed = yield* served("raiden ls", async () => listSessions(from));

    return yield* matchRows(listed.sessions, inputs, command);
  });

const resolveRow = (from: Origin, input: string, command: string) =>
  resolveRows(from, [input], command).pipe(
    Effect.flatMap(([row]) =>
      row === undefined
        ? Effect.fail(failure("not_found", `Session not found: ${input}`, "raiden ls"))
        : Effect.succeed(row),
    ),
  );

const formatLine = (line: Line) => {
  if (line.role === "user") {
    return `${bold("you")}\n${line.text || dim("(no text)")}`;
  }

  if (line.role === "assistant") {
    return `${bold("raiden")}\n${line.text || dim("(no text)")}`;
  }

  const tool = line.tool;

  if (tool === undefined) {
    return dim(line.text);
  }

  const status = tool.running
    ? dim("running")
    : tool.failed
      ? red(`failed${tool.exit === undefined ? "" : ` (exit ${tool.exit})`}`)
      : green("ok");

  const header = `${dim("▸")} ${bold(tool.name)}${line.text === "" ? "" : ` ${dim(line.text)}`} ${status}`;

  const preview = tool.output.trim();

  if (preview === "") {
    return header;
  }

  const clipped = preview.length > 400 ? `${preview.slice(0, 400)}…` : preview;

  return `${header}\n${dim(clipped)}`;
};

const readSnapshot = (endpoint: Endpoint) =>
  Effect.tryPromise({
    try: () =>
      new Promise<{ readonly view: View; readonly model: Transcript }>((resolve, reject) => {
        const socket = new WebSocket(liveUrl(endpoint), { headers: { ...endpoint.headers } });

        const timer = setTimeout(() => {
          socket.close();
          reject(new Error("Timed out waiting for session snapshot"));
        }, 15_000);

        const done = (
          error?: Error,
          result?: { readonly view: View; readonly model: Transcript },
        ) => {
          clearTimeout(timer);
          socket.close();

          if (error !== undefined) {
            reject(error);
          } else if (result !== undefined) {
            resolve(result);
          }
        };

        socket.addEventListener("error", () => {
          done(new Error("Could not connect to live session socket"));
        });

        socket.addEventListener("message", (event) => {
          const parsed = Option.flatMap(decodeFrame(String(event.data)), (frame) =>
            advance(undefined, frame),
          );

          if (Option.isNone(parsed)) {
            done(new Error("Unexpected frame from live socket"));

            return;
          }

          const model = transcript(parsed.value.view);

          if (Option.isNone(model)) {
            done(new Error("Could not decode session transcript"));

            return;
          }

          done(undefined, { view: parsed.value.view, model: model.value });
        });
      }),
    catch: (error) =>
      failure(
        "live_failed",
        error instanceof Error ? error.message : "Could not read session",
        "raiden doctor",
      ),
  });

const watchLive = (endpoint: Endpoint, mode: "forever" | "until-settled" | "after-send") =>
  Effect.tryPromise({
    try: () =>
      new Promise<void>((resolve, reject) => {
        const socket = new WebSocket(liveUrl(endpoint), { headers: { ...endpoint.headers } });

        let held: Held | undefined;

        let printedLines = 0;

        let streamedChars = 0;

        let streamingActive = false;

        let initialAssistantCount = -1;

        let seenBusy = false;

        const finish = (error?: Error) => {
          if (streamingActive && !json) {
            process.stdout.write("\n");
            streamingActive = false;
          }

          socket.close();

          if (error !== undefined) {
            reject(error);
          } else {
            resolve();
          }
        };

        const onSignal = () => {
          finish();
        };

        process.once("SIGINT", onSignal);

        const cleanup = () => {
          process.off("SIGINT", onSignal);
        };

        socket.addEventListener("error", () => {
          cleanup();
          finish(new Error("Live WebSocket error"));
        });

        socket.addEventListener("close", () => {
          cleanup();
          resolve();
        });

        socket.addEventListener("message", (event) => {
          const decoded = decodeFrame(String(event.data));

          const next = Option.flatMap(decoded, (frame) => advance(held, frame));

          if (Option.isNone(next)) {
            cleanup();
            finish(new Error("Live stream lost sync; re-run raiden watch"));

            return;
          }

          const first = held === undefined;

          held = next.value;

          const parsed = transcript(held.view);

          if (Option.isNone(parsed)) {
            return;
          }

          const model = parsed.value;

          const assistantCount = model.lines.filter((line) => line.role === "assistant").length;

          if (first) {
            initialAssistantCount = assistantCount;
          }

          if (model.busy) {
            seenBusy = true;
          }

          if (json) {
            process.stdout.write(
              `${JSON.stringify({
                rev: held.rev,
                busy: model.busy,
                failure: model.failure ?? null,
                lines: model.lines.length,
                streaming: model.streaming,
              })}\n`,
            );
          } else {
            if (model.lines.length > printedLines) {
              if (streamingActive) {
                process.stdout.write("\n");
                streamingActive = false;
                streamedChars = 0;
              }

              for (const line of model.lines.slice(printedLines)) {
                process.stdout.write(`\n${formatLine(line)}\n`);
              }

              printedLines = model.lines.length;
            }

            if (model.streaming.length > streamedChars) {
              if (!streamingActive) {
                process.stdout.write(`\n${bold("raiden")}\n`);
                streamingActive = true;
              }

              process.stdout.write(model.streaming.slice(streamedChars));
              streamedChars = model.streaming.length;
            } else if (model.streaming === "" && streamingActive) {
              process.stdout.write("\n");
              streamingActive = false;
              streamedChars = 0;
            }

            if (model.failure !== undefined) {
              process.stderr.write(`${red("✗")} ${model.failure}\n`);
            }
          }

          if (mode === "until-settled") {
            if (!model.busy && (seenBusy || assistantCount > 0 || model.failure !== undefined)) {
              cleanup();
              finish();
            }
          } else if (mode === "after-send") {
            if (
              !model.busy &&
              (seenBusy || assistantCount > initialAssistantCount || model.failure !== undefined)
            ) {
              cleanup();
              finish();
            }
          }
        });
      }),
    catch: (error) =>
      failure(
        "watch_failed",
        error instanceof Error ? error.message : "Live watch failed",
        "raiden doctor",
      ),
  });

const watchShip = (from: Origin, id: string) =>
  Effect.tryPromise({
    try: () =>
      new Promise<Row>((resolve, reject) => {
        const socket = new WebSocket(listUrl(from), { headers: { ...from.headers } });

        const timer = setTimeout(() => {
          socket.close();
          reject(new Error("Timed out waiting for ship to finish"));
        }, 120_000);

        const done = (error?: Error, row?: Row) => {
          clearTimeout(timer);
          socket.close();

          if (error !== undefined) {
            reject(error);
          } else if (row !== undefined) {
            resolve(row);
          }
        };

        socket.addEventListener("error", () => {
          done(new Error("Could not connect to live list socket"));
        });

        socket.addEventListener("message", (event) => {
          const frame = decodeListFrame(String(event.data));

          if (Option.isNone(frame) || !ListFrame.guards.row(frame.value)) {
            return;
          }

          const row = frame.value.row;

          if (row.id !== id) {
            return;
          }

          if (Ui.guards.pr_open(row.ui) || Ui.guards.error(row.ui)) {
            done(undefined, row);
          }
        });
      }),
    catch: (error) =>
      failure(
        "ship_watch_failed",
        error instanceof Error ? error.message : "Ship watch failed",
        `raiden ls`,
      ),
  });

const promptText = (raw: string, command: string) =>
  Effect.gen(function* () {
    const text = raw === "-" ? yield* readStdin : raw;

    if (text.trim() === "") {
      return yield* usage("The message cannot be empty", command);
    }

    return text;
  });

export const create = Command.make(
  "new",
  {
    repository: Argument.String("repo"),
    prompt: Argument.String("prompt"),
    model: Flag.String("model").pipe(Flag.optional),
    effort: Flag.Literals("effort", EFFORTS).pipe(Flag.optional),
    captain: Flag.Boolean("captain").pipe(Flag.withDefault(false)),
    id: Flag.String("id").pipe(Flag.optional),
    key: Flag.String("key").pipe(Flag.optional),
    watch: Flag.Boolean("watch").pipe(Flag.withAlias("w"), Flag.withDefault(false)),
  },
  ({ repository, prompt, model, effort, captain, id, key, watch }) =>
    Effect.gen(function* () {
      const repo = yield* normalizeRepo(repository, "new");

      const text = yield* promptText(prompt, "new");

      const chosenModel =
        Option.isSome(model) || Option.isSome(effort)
          ? yield* parseModel(
              Option.getOrElse(model, () => DEFAULT_NAME),
              "new",
              effort,
            )
          : undefined;

      const sessionId = Option.getOrElse(id, () => randomUUID().replaceAll("-", "").slice(0, 12));

      if (Option.isNone(sessionIdSchema(sessionId))) {
        return yield* usage(`Invalid session id: ${sessionId}`, "new");
      }

      const opKey = Option.getOrElse(key, () => randomUUID());

      const { url, origin: from } = yield* connect;

      const body = {
        id: sessionId,
        repo,
        text,
        kind: captain ? ("captain" as const) : ("session" as const),
        model: chosenModel,
      };

      const created = yield* served("raiden doctor", async () => createSession(from, body, opKey));

      const sessionLink = new URL(`/s/${encodeURIComponent(created.id)}`, url).href;

      const modelLabel =
        chosenModel === undefined
          ? DEFAULT_NAME
          : `${chosenModel.provider}/${chosenModel.model}${Option.match(effort, { onNone: () => "", onSome: (asked) => ` at ${asked}` })}`;

      if (watch) {
        if (!json) {
          yield* say(
            `${green("✓")} Started ${bold(created.id)} on ${repo} ${dim(`(${modelLabel})`)}`,
          );
        }

        yield* watchLive({ ...from, session: created.id }, "until-settled");

        return;
      }

      yield* output(
        {
          id: created.id,
          accepted: created.accepted,
          repo,
          kind: body.kind,
          model: modelLabel,
          url: sessionLink,
        },
        [
          `${green("✓")} Started ${bold(created.id)} on ${repo} ${dim(`(${modelLabel}${captain ? " · captain" : ""})`)}`,
          `  ${sessionLink}`,
          dim(`  Watch it: raiden watch ${short(created.id)}`),
        ].join("\n"),
      );
    }),
);

export const ls = Command.make(
  "ls",
  {
    all: Flag.Boolean("all").pipe(Flag.withDefault(false)),
    repo: Flag.String("repo").pipe(Flag.optional),
    search: Flag.String("search").pipe(Flag.optional),
  },
  ({ all, repo, search }) =>
    Effect.gen(function* () {
      const { origin: from } = yield* connect;

      const listed = yield* served("raiden doctor", async () => listSessions(from));

      const needle = Option.isSome(search) ? search.value.trim().toLowerCase() : undefined;

      const repoFilter = Option.isSome(repo) ? repo.value.trim().toLowerCase() : undefined;

      const filtered = listed.sessions.filter((row) => {
        if (!all && (row.settled === true || row.kind === "subagent")) {
          return false;
        }

        if (repoFilter !== undefined && row.repo.toLowerCase() !== repoFilter) {
          return false;
        }

        if (needle !== undefined && needle !== "") {
          const haystack = `${row.id} ${row.repo} ${row.title ?? ""} ${row.prompt}`.toLowerCase();

          return haystack.includes(needle);
        }

        return true;
      });

      yield* output(
        {
          sessions: filtered.map((row) => ({
            id: row.id,
            repo: row.repo,
            title: row.title,
            prompt: row.prompt,
            state: uiState(row),
            kind: row.kind ?? "session",
            settled: row.settled === true,
            updated: row.updated,
          })),
        },
        filtered.length === 0
          ? needle !== undefined
            ? `No sessions match "${search.pipe(Option.getOrElse(() => ""))}".`
            : `No active sessions. Start one: raiden new owner/repo "What to do"`
          : table([
              ["ID", "STATE", "KIND", "ACTIVE", "REPOSITORY", "TITLE"],
              ...filtered.map((row) => [
                short(row.id),
                uiState(row),
                row.kind ?? "session",
                ago(row.updated),
                row.repo,
                row.title ?? row.prompt,
              ]),
            ]),
      );
    }),
);

export const read = Command.make(
  "read",
  {
    id: Argument.String("id"),
    last: Flag.Int("last").pipe(Flag.withDefault(5)),
    role: Flag.Literals("role", ["user", "assistant"]).pipe(Flag.optional),
  },
  ({ id, last, role }) =>
    Effect.gen(function* () {
      if (last < 1 || last > 500) {
        return yield* usage("--last must be an integer from 1 to 500", "read");
      }

      const { origin: from } = yield* connect;

      const row = yield* resolveRow(from, id, "read");

      const { view, model } = yield* readSnapshot({ ...from, session: row.id });

      const doc = agentDocOf(view);

      const activeModel =
        Option.isSome(doc) && doc.value.docs["pi.agent"] !== undefined
          ? `${doc.value.docs["pi.agent"].model.provider}/${doc.value.docs["pi.agent"].model.modelId}`
          : `${DEFAULT_MODEL.provider}/${DEFAULT_MODEL.id}`;

      const messages = model.lines
        .filter((line) => Option.isNone(role) || line.role === role.value)
        .slice(-last);

      yield* output(
        {
          id: row.id,
          repo: row.repo,
          title: row.title,
          state: uiState(row),
          model: activeModel,
          busy: model.busy,
          failure: model.failure ?? null,
          messages: messages.map((line) => ({
            id: line.id,
            role: line.role,
            text: line.text,
            tool:
              line.tool === undefined ? null : { name: line.tool.name, failed: line.tool.failed },
          })),
        },
        [
          `${bold(row.title ?? row.prompt)} ${dim(`· ${row.repo} · ${activeModel} · ${uiState(row)}`)}`,
          ...messages.map((line) => `\n${formatLine(line)}`),
          ...(model.streaming !== "" ? [`\n${bold("raiden")}\n${model.streaming}`] : []),
          ...(model.busy ? ["", dim("… still working")] : []),
          ...(model.failure === undefined ? [] : ["", `${red("✗")} ${model.failure}`]),
        ].join("\n"),
      );
    }),
);

export const watch = Command.make(
  "watch",
  {
    id: Argument.String("id"),
    untilSettled: Flag.Boolean("until-settled").pipe(Flag.withDefault(false)),
  },
  ({ id, untilSettled }) =>
    Effect.gen(function* () {
      const { origin: from } = yield* connect;

      const row = yield* resolveRow(from, id, "watch");

      if (!json) {
        yield* say(
          `${bold(row.title ?? row.prompt)} ${dim(`· ${short(row.id)} · ${row.repo} · Ctrl-C to stop`)}`,
        );
      }

      yield* watchLive({ ...from, session: row.id }, untilSettled ? "until-settled" : "forever");
    }),
);

export const send = Command.make(
  "send",
  {
    id: Argument.String("id"),
    text: Argument.String("text"),
    key: Flag.String("key").pipe(Flag.optional),
    watch: Flag.Boolean("watch").pipe(Flag.withAlias("w"), Flag.withDefault(false)),
  },
  ({ id, text, key, watch }) =>
    Effect.gen(function* () {
      const message = yield* promptText(text, "send");

      const { origin: from } = yield* connect;

      const row = yield* resolveRow(from, id, "send");

      const opKey = Option.getOrElse(key, () => randomUUID());

      const endpoint: Endpoint = { ...from, session: row.id };

      const receipt = yield* served("raiden ls", async () => submit(endpoint, message, opKey));

      if (watch) {
        if (!json) {
          yield* say(`${green("✓")} Sent to ${bold(short(row.id))}`);
        }

        yield* watchLive(endpoint, "after-send");

        return;
      }

      yield* output(
        { id: row.id, operationId: receipt.operationId, accepted: receipt.accepted },
        `${green("✓")} Sent to ${bold(short(row.id))} ${dim(receipt.accepted ? "" : "(duplicate)")}`,
      );
    }),
);

export const models = Command.make("models", {}, () =>
  Effect.gen(function* () {
    const { origin: from } = yield* connect;

    const status = yield* served("raiden doctor", async () => modelsStatus(from));

    const rows = OFFER.flatMap((entry) => {
      const ready = unlocked(status, entry.provider);

      return entry.models.map(({ id, efforts }) => ({
        provider: entry.provider,
        name: nameOf(entry.provider),
        model: id,
        efforts,
        unlocked: ready,
        isDefault: entry.provider === DEFAULT_MODEL.provider && id === DEFAULT_MODEL.id,
      }));
    });

    yield* output(
      { models: rows },
      table([
        ["MODEL", "PROVIDER", "EFFORTS", "STATUS"],
        ...rows.map((row) => [
          `${row.provider}/${row.model}${row.isDefault ? " (default)" : ""}`,
          row.name,
          row.efforts.join(" "),
          row.unlocked ? green("ready") : dim("locked"),
        ]),
      ]),
    );
  }),
);

export const model = Command.make(
  "model",
  {
    id: Argument.String("id"),
    choice: Argument.String("model"),
    effort: Flag.Literals("effort", EFFORTS).pipe(Flag.optional),
  },
  ({ id, choice, effort }) =>
    Effect.gen(function* () {
      const parsed = yield* parseModel(choice, "model", effort);

      const { origin: from } = yield* connect;

      const row = yield* resolveRow(from, id, "model");

      const updated = yield* served("raiden models", async () =>
        setModel({ ...from, session: row.id }, parsed),
      );

      yield* output(
        {
          id: row.id,
          provider: updated.provider,
          model: updated.model,
          effort: updated.effort ?? null,
        },
        `${green("✓")} ${bold(short(row.id))} → ${updated.provider}/${updated.model}${updated.effort === undefined ? "" : ` at ${updated.effort}`}`,
      );
    }),
);

export const diff = Command.make("diff", { id: Argument.String("id") }, ({ id }) =>
  Effect.gen(function* () {
    const { origin: from } = yield* connect;

    const row = yield* resolveRow(from, id, "diff");

    const result = yield* served("raiden ls", async () => changes({ ...from, session: row.id }));

    yield* output({ id: row.id, diff: result.diff }, result.diff || dim("(no changes)"));
  }),
);

export const ship = Command.make(
  "ship",
  {
    id: Argument.String("id"),
    key: Flag.String("key").pipe(Flag.optional),
    watch: Flag.Boolean("watch").pipe(Flag.withAlias("w"), Flag.withDefault(false)),
  },
  ({ id, key, watch }) =>
    Effect.gen(function* () {
      const { origin: from } = yield* connect;

      const row = yield* resolveRow(from, id, "ship");

      const opKey = Option.getOrElse(key, () => randomUUID());

      const receipt = yield* served("raiden ls", async () =>
        shipSession({ ...from, session: row.id }, opKey),
      );

      if (!watch) {
        yield* output(
          { id: row.id, operationId: receipt.operationId, accepted: receipt.accepted },
          `${green("✓")} Shipping ${bold(short(row.id))} ${dim(receipt.accepted ? "" : "(duplicate)")}`,
        );

        return;
      }

      if (!json) {
        yield* say(`${green("✓")} Shipping ${bold(short(row.id))}…`);
      }

      const finalRow = yield* watchShip(from, row.id);

      if (Ui.guards.pr_open(finalRow.ui)) {
        const prUrl = `https://github.com/${finalRow.repo}/pull/${finalRow.ui.number}`;

        yield* output(
          { id: row.id, pr: finalRow.ui.number, url: prUrl },
          `${green("✓")} PR #${finalRow.ui.number}  ${prUrl}`,
        );

        return;
      }

      if (Ui.guards.error(finalRow.ui)) {
        return yield* failure("ship_failed", finalRow.ui.detail, `raiden debug ${short(row.id)}`);
      }
    }),
);

export const retry = Command.make(
  "retry",
  {
    id: Argument.String("id"),
    key: Flag.String("key").pipe(Flag.optional),
  },
  ({ id, key }) =>
    Effect.gen(function* () {
      const { origin: from } = yield* connect;

      const row = yield* resolveRow(from, id, "retry");

      const opKey = Option.getOrElse(key, () => randomUUID());

      const receipt = yield* served("raiden ls", async () =>
        retryClone({ ...from, session: row.id }, opKey),
      );

      yield* output(
        { id: row.id, operationId: receipt.operationId, accepted: receipt.accepted },
        `${green("✓")} Retrying clone for ${bold(short(row.id))}`,
      );
    }),
);

export const sandbox = Command.make(
  "sandbox",
  {
    id: Argument.String("id"),
    action: Argument.Literals("action", ["stop", "restart"]).pipe(Argument.optional),
  },
  ({ id, action }) =>
    Effect.gen(function* () {
      const { origin: from } = yield* connect;

      const row = yield* resolveRow(from, id, "sandbox");

      const endpoint: Endpoint = { ...from, session: row.id };

      const status = Option.isSome(action)
        ? yield* served("raiden ls", async () => sandboxAction(endpoint, action.value))
        : yield* served("raiden ls", async () => sandboxStatus(endpoint));

      const servers = status.servers.map(
        (server) => `  :${server.port} [${server.state}] ${server.command}`,
      );

      yield* output(
        {
          id: row.id,
          running: status.running,
          servers: status.servers.map((server) => ({
            port: server.port,
            command: server.command,
            state: server.state,
          })),
        },
        [
          `${bold(short(row.id))}  sandbox: ${status.running ? green("awake") : dim("asleep")}`,
          ...servers,
        ].join("\n"),
      );
    }),
);

export const preview = Command.make(
  "preview",
  {
    id: Argument.String("id"),
    port: Argument.Int("port"),
  },
  ({ id, port }) =>
    Effect.gen(function* () {
      const { origin: from } = yield* connect;

      const row = yield* resolveRow(from, id, "preview");

      const link = yield* served("raiden ls", async () =>
        previewLink({ ...from, session: row.id }, String(port)),
      );

      yield* output({ id: row.id, port, url: link.url }, link.url);
    }),
);

export const open = Command.make(
  "open",
  { id: Argument.String("id").pipe(Argument.optional) },
  ({ id }) =>
    Effect.gen(function* () {
      const { url, origin: from } = yield* connect;

      const full = Option.isSome(id) ? (yield* resolveRow(from, id.value, "open")).id : undefined;

      const target = new URL(full === undefined ? "/" : `/s/${encodeURIComponent(full)}`, url).href;

      yield* launch(target);
      yield* output({ url: target }, `Opened ${target}`);
    }),
);

export const interrupt = Command.make("interrupt", { id: Argument.String("id") }, ({ id }) =>
  Effect.gen(function* () {
    const { origin: from } = yield* connect;

    const row = yield* resolveRow(from, id, "interrupt");

    const result = yield* served("raiden ls", async () =>
      interruptSession({ ...from, session: row.id }),
    );

    yield* output(
      { id: row.id, ok: result.ok },
      `${green("✓")} Interrupted ${bold(short(row.id))}`,
    );
  }),
);

const settleCommand = (name: "settle" | "unsettle", target: boolean) =>
  Command.make(name, { ids: Argument.String("id").pipe(Argument.atLeast(1)) }, ({ ids }) =>
    Effect.gen(function* () {
      const { origin: from } = yield* connect;

      const rows = yield* resolveRows(from, ids, name);

      const updated: Array<Row> = [];

      for (const row of rows) {
        updated.push(
          yield* served("raiden ls", async () =>
            settleSession({ ...from, session: row.id }, target),
          ),
        );
      }

      const past = target ? "Settled" : "Unsettled";

      yield* output(
        updated.map((row) => ({ id: row.id, settled: row.settled === true })),
        updated.map((row) => `${green("✓")} ${past} ${bold(short(row.id))}`).join("\n"),
      );
    }),
  );

export const settle = settleCommand("settle", true);

export const unsettle = settleCommand("unsettle", false);
