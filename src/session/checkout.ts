import { joined } from "../core/bytes.ts";
import { Option, Schema } from "effect";
import { serial } from "./exec.ts";
import type { Old } from "./legacy.ts";
import { ROOT } from "./root.ts";
import { bash, finished, isScriptFailed, node, said } from "./sandbox.ts";
import type { Sandbox } from "./sandbox.ts";
import { decodeSparse, encodeSparse, openSaves } from "./save.ts";
import type { Part, Saved, Saves } from "./save.ts";
import { MAX_UNTRACKED } from "./tree.ts";

export const MAX_AGENTS_BYTES = 262_144;

const MAX_SAVE_BYTES = 268_435_456;

const GONE = 4;

const TOO_LARGE = 5;

const ATTEMPTS = 3;

const NOT_CLONED = "The repository is not cloned yet.";

const STOPPED = "The sandbox was stopped while the repository was cloning.";

const RESTARTED =
  "[the sandbox was restarted from the last save: ignored files such as node_modules are gone and servers have stopped]";

const RESTARTED_LATE = `${RESTARTED}\n[changes made since that save are gone too]`;

const KINDS = ["bundle", "patch"] as const;

const RUNNER_LANDING = "runner-landing";

const HEADER =
  /^raiden-save (?<head>[0-9a-f]+) (?<base>[0-9a-f]+) (?<changes>[01]) (?<full>[01]) (?<bundle>\d+) (?<patch>\d+) (?<agents>\d+) (?<branch>\S+) (?<revision>[0-9a-f]{40,64})$/u;

const Header = Schema.Struct({
  revision: Schema.String,
  head: Schema.String,
  base: Schema.String,
  changes: Schema.NumberFromString,
  full: Schema.NumberFromString,
  bundle: Schema.NumberFromString,
  patch: Schema.NumberFromString,
  agents: Schema.NumberFromString,
  branch: Schema.String,
});

const headerOf = Schema.decodeUnknownOption(Header);

const headerIn = (bytes: Uint8Array) =>
  headerOf(HEADER.exec(new TextDecoder().decode(bytes))?.groups);

export type Legacy = {
  readonly repo: string;
  readonly branch: string;
  readonly base: string;
  readonly defaultBranch: string;
  readonly old: Old;
};

export type CheckoutHost = {
  readonly sandbox: Sandbox;
  readonly storage: DurableObjectStorage;
  readonly base: () => string | undefined;
  readonly quiet: () => boolean;
  readonly legacy: () => Legacy | undefined;
  readonly saved: (save: Promise<void>) => void;
};

export const persist = async <A>(work: () => Promise<A>, lasting: (reason: string) => boolean) => {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await work();
    } catch (error) {
      if (attempt === ATTEMPTS || lasting(String(error))) {
        throw error;
      }
    }
  }
};

const streamOf = (parts: Iterator<Uint8Array>) =>
  new ReadableStream<Uint8Array>({
    pull: (controller) => {
      const next = parts.next();

      if (next.done === true) {
        controller.close();
      } else {
        controller.enqueue(next.value);
      }
    },
  });

const receive = async (stdout: ReadableStream<Uint8Array>, saves: Saves) => {
  const into = saves.begin();

  const agents: Array<Uint8Array> = [];

  const opening: Array<Uint8Array> = [];

  let header = Option.none<typeof Header.Type>();

  let seen = 0;

  const place = (sizes: typeof Header.Type, chunk: Uint8Array) => {
    let start = 0;

    const section = (size: number, write: (bytes: Uint8Array) => void) => {
      const from = Math.max(start, seen);

      const to = Math.min(start + size, seen + chunk.length);

      if (from < to) {
        write(chunk.subarray(from - seen, to - seen));
      }

      start += size;
    };

    section(sizes.bundle, into.bundle.write);
    section(sizes.patch, into.patch.write);
    section(sizes.agents, (bytes) => agents.push(bytes.slice()));
    seen += chunk.length;
  };

  for await (const chunk of stdout) {
    if (Option.isSome(header)) {
      place(header.value, chunk);
    } else {
      opening.push(chunk);

      const all = joined(opening);

      const end = all.indexOf(10);

      if (end !== -1) {
        header = headerIn(all.subarray(0, end));

        if (Option.isSome(header)) {
          place(header.value, all.subarray(end + 1));
        }
      }
    }
  }

  into.bundle.flush();
  into.patch.flush();

  return header.pipe(
    Option.filter((sizes) => sizes.bundle + sizes.patch + sizes.agents === seen),
    Option.map(({ head, base, branch, changes, full, bundle, revision }) => ({
      revision,
      head,
      base,
      branch,
      changes,
      full,
      bundleBytes: bundle,
      agents: agents.length === 0 ? null : new TextDecoder().decode(joined(agents)),
    })),
  );
};

export const openCheckout = (host: CheckoutHost) => {
  const { sandbox } = host;

  const saves = openSaves(host.storage);

  const chain = serial();

  let ready = false;

  let waking: Promise<void> | undefined;

  let stopping: Promise<void> | undefined;

  let life = 0;

  let epoch = 0;

  let writes = 0;

  let queued = false;

  let notice = Option.none<string>();

  let lastExit: { readonly exec: string; readonly at: number } | null = null;

  let lastSave: { readonly at: number; readonly bundleBytes: number } | null = null;

  let lastClone: {
    readonly at: number;
    readonly ms: number;
    readonly mode: "lazy" | "sparse" | "full";
    readonly paths: number;
  } | null = null;

  let lastWake: { readonly at: number; readonly ms: number; readonly sparse: boolean } | null =
    null;

  const touch = () => {
    writes += 1;
    saves.stale();
  };

  const writeSave = async (signal?: AbortSignal) => {
    signal?.throwIfAborted();

    const row = saves.row();

    if (row === undefined || row.stale === 0) {
      return;
    }

    if (!sandbox.running()) {
      throw new Error("The sandbox stopped before its changes were saved.");
    }

    await sandbox.start();

    const before = writes;

    try {
      const saved = await finished(
        await bash(sandbox, "save", [
          ROOT,
          host.base() ?? row.base,
          String(MAX_UNTRACKED),
          String(MAX_SAVE_BYTES),
          String(MAX_AGENTS_BYTES),
        ]),
        async (stdout) => receive(stdout, saves),
      );

      if (Option.isNone(saved)) {
        throw new Error("The save did not all arrive.");
      }

      signal?.throwIfAborted();
      const { bundleBytes, ...headline } = saved.value;

      saves.flip(headline);

      if (writes !== before) {
        saves.stale();
      }

      await host.storage.sync();
      lastSave = { at: Date.now(), bundleBytes };
    } catch (error) {
      if (isScriptFailed(error) && error.exit === TOO_LARGE) {
        saves.note(error.message);

        return;
      }

      if (isScriptFailed(error) && error.exit === GONE) {
        ready = false;
      }

      throw error;
    }
  };

  const save = async () => chain(writeSave);

  const marked = async () => {
    const probe = await sandbox.exec(["test", "-f", `${ROOT}/.git/raiden/ready`]);

    return (await probe.exitCode) === 0;
  };

  const restore = async (row: Saved, current: () => boolean) => {
    const started = Date.now();

    const sparse = decodeSparse(row.sparse);

    await persist(
      async () => {
        await sandbox.start();

        return said(sandbox, "wake", [ROOT, row.repo, row.branch, row.origin, ...(sparse ?? [])], {
          stdin: streamOf(saves.parts(row.gen, "bundle")),
        });
      },
      () => !current(),
    );

    if (!current()) {
      throw new Error(STOPPED);
    }

    if (row.stale === 1 || row.gen > 1) {
      notice = Option.some(row.stale === 1 ? RESTARTED_LATE : RESTARTED);
    }

    saves.woke();
    lastWake = { at: Date.now(), ms: Date.now() - started, sparse: sparse !== null };
  };

  const saveClone = (
    repo: string,
    branch: string,
    head: string,
    defaultBranch: string,
    sparse: string | null,
    agents: string | null = null,
  ) =>
    saves.put({
      repo,
      branch,
      defaultBranch,
      head,
      origin: head,
      base: head,
      changes: 0,
      full: 0,
      agents,
      sparse,
    });

  const upgrade = async (old: Legacy) => {
    const { repo, branch, base, defaultBranch } = old;

    await said(sandbox, "wake", [ROOT, repo, branch, base], {
      stdin: streamOf([].values()),
    });
    await finished(
      await node(sandbox, ["apply", ROOT, "1"], { stdin: await old.old.files() }),
      async (stdout) => new Response(stdout).text(),
    );
    saveClone(repo, branch, base, defaultBranch, null);
    touch();
    await save();
  };

  const rouse = async (current: () => boolean) => {
    const own = () => {
      if (!current()) {
        throw new Error(STOPPED);
      }
    };

    await stopping?.catch(() => undefined);
    own();

    const row = saves.row();

    const old = row === undefined ? host.legacy() : undefined;

    if (row === undefined && old === undefined) {
      throw new Error(NOT_CLONED);
    }

    await sandbox.start();
    own();

    const kept = row !== undefined && (await marked());

    own();

    if (kept) {
      ready = true;

      return;
    }

    if (row !== undefined) {
      await restore(row, current);
    } else if (old !== undefined) {
      await upgrade(old);
      own();
    }

    epoch += 1;
    ready = true;
  };

  const wake = async () => {
    if (waking === undefined) {
      if (ready && sandbox.running()) {
        return;
      }

      ready = false;

      const mine = life;

      const attempt = rouse(() => life === mine).finally(() => {
        if (waking === attempt) {
          waking = undefined;
        }
      });

      waking = attempt;
    }

    await waking;
  };

  const settled = async () => {
    await chain(async () => undefined);

    return saves.row();
  };

  const fresh = async () => {
    const row = await settled();

    if (row === undefined) {
      throw new Error(NOT_CLONED);
    }

    if (sandbox.running() && host.quiet()) {
      if ((host.base() ?? row.base) !== row.base) {
        touch();
      }

      await save();
    }

    return saves.row() ?? row;
  };

  const saveSoon = () => {
    if (!queued) {
      queued = true;
      host.saved(
        chain(async () => {
          queued = false;
          await writeSave();
        }),
      );
    }
  };

  const destroy = async () => {
    ready = false;
    life += 1;
    waking = undefined;

    const stop = sandbox.destroy();

    stopping = stop;
    await stop;
  };

  const warm = async () => {
    await wake();

    if ((saves.row()?.revision ?? null) === null && host.quiet()) {
      touch();
      await save();
    }
  };

  const discard = async (exec: string) => {
    if (host.storage.kv.get(RUNNER_LANDING) === exec) {
      await destroy();
      host.storage.kv.delete(RUNNER_LANDING);
    }
  };

  const land = async (exec: string, apply: () => Promise<void>, signal: AbortSignal) => {
    await wake();

    await chain(async () => {
      signal.throwIfAborted();
      host.storage.kv.put(RUNNER_LANDING, exec);
      touch();

      try {
        await host.storage.sync();
        signal.throwIfAborted();
        await apply();
        await writeSave(signal);

        const note = saves.row()?.note;

        if (note !== undefined && note !== null) {
          throw new Error(note);
        }

        host.storage.kv.delete(RUNNER_LANDING);
      } catch (error) {
        await discard(exec);

        throw error;
      }
    });
  };

  return {
    sandbox,
    commandExited: (exec: string) => {
      lastExit = { exec, at: Date.now() };
    },
    timings: () => ({ lastExit, lastSave, lastClone, lastWake }),
    wake,
    warm,
    touch,
    land,
    discard: async (exec: string) => chain(async () => discard(exec)),
    save,
    saveSoon,
    settled,
    fresh,
    latest: async () => {
      const row = await settled();

      if (row?.stale === 1 && row.note === null && sandbox.running() && host.quiet()) {
        saveSoon();
      }

      return row;
    },
    flushed: async () => {
      if (saves.row() === undefined) {
        await wake();
      }

      if (sandbox.running()) {
        await save();
      }

      return saves.row();
    },
    saved: saves.row,
    legacy: () => (saves.row() === undefined ? host.legacy()?.old : undefined),
    epoch: () => epoch,
    patch: (row: Saved) =>
      new TextDecoder().decode(joined(Array.from(saves.parts(row.gen, "patch")))),
    notice: () => {
      const said = notice;

      notice = Option.none();

      return said;
    },
    unsaved: () => Option.fromNullishOr(saves.row()?.note),
    cloned: (
      repo: string,
      branch: string,
      head: string,
      defaultBranch: string,
      sparse?: ReadonlyArray<string> | null,
      ms?: number,
    ) => {
      const encoded = encodeSparse(sparse);

      saveClone(repo, branch, head, defaultBranch, encoded);
      ready = true;
      epoch += 1;
      lastClone = {
        at: Date.now(),
        ms: ms ?? 0,
        mode: encoded === null ? "full" : "sparse",
        paths: sparse?.length ?? 0,
      };
    },
    deferred: (
      repo: string,
      branch: string,
      head: string,
      defaultBranch: string,
      ms: number,
      agents: string | null = null,
      sparse?: ReadonlyArray<string> | null,
    ) => {
      saveClone(repo, branch, head, defaultBranch, encodeSparse(sparse), agents);
      lastClone = { at: Date.now(), ms, mode: "lazy", paths: sparse?.length ?? 0 };
    },
    slice: (gen: number, kind: Part, from: number) =>
      saves.row()?.gen === gen ? saves.slice(gen, kind, from) : undefined,
    adopt: async (
      row: Saved,
      branch: string,
      pull: (kind: Part, from: number) => Promise<ReadonlyArray<ArrayBuffer> | undefined>,
    ) => {
      const into = saves.begin();

      for (const kind of KINDS) {
        let next = 0;

        for (;;) {
          const parts = await pull(kind, next);

          if (parts === undefined) {
            throw new Error("The session being forked was saved again while it was copied.");
          }

          if (parts.length === 0) {
            break;
          }

          for (const part of parts) {
            into[kind].write(new Uint8Array(part));
          }

          next += parts.length;
        }

        into[kind].flush();
      }

      saves.put({ ...row, branch });
    },
    destroy,
  };
};

export type Checkout = ReturnType<typeof openCheckout>;
