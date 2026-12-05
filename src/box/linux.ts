import { Option, Schema } from "effect";
import { Hex } from "effect/encoding";
import kernelWasm from "unkernel/unkernel.wasm";
import {
  CowDisk,
  DistroDisk,
  ZeroBase,
  bundledBoot,
  createKernel,
  decodeKwsparse,
  gunzipIfNeeded,
} from "unkernel/web";
import type { BlockDevice, KernelInstance, OverlayStore, StoreIndex } from "unkernel/web";
import type { BoxExecResult, BoxLinuxFlush, BoxSqlResult } from "../protocol/box.ts";
import { workersNetBackend } from "./linux-net.ts";

export const ALPINE_KEY = "system/unkernel/alpine-3.24.4.erofs";

export const ALPINE_URL =
  "https://github.com/pithings/unkernel/releases/download/v0.3.0-261130-3ef745b/alpine.erofs";

export const ALPINE_BYTES = 4_046_848;

export const ALPINE_SHA256 =
  "sha256:b7f5c84d35dbcb999a8b59e57928fc3411e5f153d7cbf8422dd8efee60da15af";

const BLOCK = 4096;

const MEMORY_MIB = 48;

const MAX_OUTPUT = 64_000;

export const SYNC_TIMEOUT = 5000;

export const DEFAULT_EXEC_TIMEOUT = 600_000;

export const CANCEL_GRACE = 1000;

const encoder = new TextEncoder();

const metaRowOf = Schema.decodeUnknownOption(Schema.Struct({ v: Schema.String }));

const idxRowOf = Schema.decodeUnknownOption(Schema.Struct({ idx: Schema.Number }));

const blockRowOf = Schema.decodeUnknownOption(
  Schema.Struct({
    idx: Schema.Number,
    data: Schema.instanceOf(ArrayBuffer),
  }),
);

const clip = (text: string) =>
  text.length > MAX_OUTPUT ? `${text.slice(0, MAX_OUTPUT)}\n…(truncated)` : text;

const bufferDisk = (bytes: Uint8Array) =>
  ({
    size: bytes.byteLength,
    readOnly: true,
    flags: 1,
    read(off: number, views: Array<Uint8Array>) {
      let pos = off;

      for (const view of views) {
        const end = Math.min(pos + view.byteLength, bytes.byteLength);

        const count = Math.max(0, end - pos);

        if (count > 0) {
          view.set(bytes.subarray(pos, pos + count), 0);
        }

        if (count < view.byteLength) {
          view.fill(0, count);
        }

        pos += view.byteLength;
      }
    },
    write() {
      throw new Error("read-only disk");
    },
  }) satisfies BlockDevice;

const openSqlStore = (storage: DurableObjectStorage) => {
  storage.sql.exec(
    "CREATE TABLE IF NOT EXISTS _uk_blocks (idx INTEGER PRIMARY KEY, data BLOB NOT NULL) WITHOUT ROWID",
  );
  storage.sql.exec(
    "CREATE TABLE IF NOT EXISTS _uk_meta (k TEXT PRIMARY KEY, v TEXT NOT NULL) WITHOUT ROWID",
  );

  const getMeta = (key: string) => {
    const [row] = storage.sql
      .exec("SELECT v FROM _uk_meta WHERE k = ?", key)
      .toArray()
      .flatMap((raw) => Option.toArray(metaRowOf(raw)));

    return row?.v;
  };

  const setMeta = (key: string, value: string) => {
    storage.sql.exec("INSERT OR REPLACE INTO _uk_meta (k, v) VALUES (?, ?)", key, value);
  };

  const clear = async () => {
    storage.transactionSync(() => {
      storage.sql.exec("DELETE FROM _uk_blocks");
      storage.sql.exec("DELETE FROM _uk_meta");
    });
    await storage.sync();
  };

  const store = {
    name: "do-sqlite:kwdata",
    open: async (identity: string, opts?: { onMismatch?: "clear" | "refuse"; write?: boolean }) => {
      const savedId = getMeta("identity");

      const initialized = getMeta("initialized") === "1";

      if (savedId !== undefined && savedId !== identity) {
        if (opts?.onMismatch === "clear") {
          await clear();

          return {
            keys: new Set<number>(),
            initialized: false,
            cleared: savedId,
          } satisfies StoreIndex;
        }

        return { keys: new Set<number>(), initialized, mismatch: savedId } satisfies StoreIndex;
      }

      const keys = new Set<number>();

      for (const raw of storage.sql.exec("SELECT idx FROM _uk_blocks").toArray()) {
        const parsed = idxRowOf(raw);

        if (Option.isSome(parsed)) {
          keys.add(parsed.value.idx);
        }
      }

      const genStr = getMeta("gen");

      const uid = getMeta("uid");

      const index: StoreIndex = {
        keys,
        initialized,
        gen: genStr !== undefined ? Number(genStr) : 0,
      };

      if (uid !== undefined) {
        index.uid = uid;
      }

      return index;
    },
    getBlocks: async (blocks: Array<number>) => {
      const out = new Map<number, Uint8Array>();

      for (let i = 0; i < blocks.length; i += 80) {
        const chunk = blocks.slice(i, i + 80);

        const placeholders = chunk.map(() => "?").join(",");

        for (const raw of storage.sql
          .exec(`SELECT idx, data FROM _uk_blocks WHERE idx IN (${placeholders})`, ...chunk)
          .toArray()) {
          const parsed = blockRowOf(raw);

          if (Option.isSome(parsed)) {
            out.set(parsed.value.idx, new Uint8Array(parsed.value.data));
          }
        }
      }

      return out;
    },
    save: async (
      puts: Array<[number, Uint8Array]>,
      dels: Array<number>,
      meta?: { gen: number },
    ) => {
      storage.transactionSync(() => {
        for (const [idx, buf] of puts) {
          storage.sql.exec(
            "INSERT OR REPLACE INTO _uk_blocks (idx, data) VALUES (?, ?)",
            idx,
            buf.byteLength === 0 ? new Uint8Array(0) : buf,
          );
        }

        for (const idx of dels) {
          storage.sql.exec("DELETE FROM _uk_blocks WHERE idx = ?", idx);
        }

        if (meta !== undefined) {
          setMeta("gen", String(meta.gen));
        }
      });
      await storage.sync();
    },
    clear,
  } satisfies OverlayStore;

  const seed = async (blocks: Array<[number, Uint8Array]>, identity: string) => {
    const uid = crypto.randomUUID();

    storage.transactionSync(() => {
      storage.sql.exec("DELETE FROM _uk_blocks");
      storage.sql.exec("DELETE FROM _uk_meta");

      for (const [idx, buf] of blocks) {
        storage.sql.exec("INSERT INTO _uk_blocks (idx, data) VALUES (?, ?)", idx, buf);
      }

      setMeta("identity", identity);
      setMeta("uid", uid);
      setMeta("gen", "0");
      setMeta("initialized", "1");
    });
    await storage.sync();

    return uid;
  };

  return { store, seed };
};

const openSqlDataDisk = async (storage: DurableObjectStorage, templateGz: Uint8Array) => {
  const tpl = decodeKwsparse(await gunzipIfNeeded(templateGz));

  if (tpl.blockSize !== BLOCK) {
    throw new Error(`Unexpected kwsparse block size ${tpl.blockSize}.`);
  }

  const identity = `kwdata-v1 size=${tpl.size} bs=${BLOCK}`;

  const { store, seed } = openSqlStore(storage);

  const state = await store.open(identity, { onMismatch: "refuse" });

  if (state.mismatch !== undefined) {
    throw new Error(`Disk identity mismatch: ${state.mismatch}.`);
  }

  const disk = new CowDisk(new ZeroBase(tpl.size), { store });

  if (!state.initialized) {
    const blocks: Array<[number, Uint8Array]> = tpl.indices.map((block, index) => [
      block,
      tpl.block(index).slice(),
    ]);

    const uid = await seed(blocks, identity);

    disk.adoptStore({ keys: new Set(tpl.indices), initialized: true, gen: 0, uid }, identity);
  } else {
    disk.adoptStore(state, identity);
  }

  disk.identity = identity;

  return disk;
};

const sha256 = async (bytes: Uint8Array<ArrayBuffer>) =>
  `sha256:${Hex.encode(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)))}`;

const verifyAlpine = async (bytes: Uint8Array<ArrayBuffer>) =>
  bytes.byteLength === ALPINE_BYTES && (await sha256(bytes)) === ALPINE_SHA256;

export const loadAlpine = async (files: R2Bucket) => {
  const cached = await files.get(ALPINE_KEY);

  if (cached !== null) {
    const bytes = new Uint8Array(await cached.arrayBuffer());

    if (!(await verifyAlpine(bytes))) {
      await files.delete(ALPINE_KEY).catch(() => undefined);

      throw new Error("Cached Alpine rootfs failed SHA-256 verification; removed from cache.");
    }

    return bytes;
  }

  const response = await fetch(ALPINE_URL);

  if (!response.ok) {
    throw new Error(`Failed to fetch Alpine rootfs (${response.status}).`);
  }

  const bytes = new Uint8Array(await response.arrayBuffer());

  if (bytes.byteLength !== ALPINE_BYTES) {
    throw new Error(`Unexpected Alpine rootfs size (${bytes.byteLength}).`);
  }

  if ((await sha256(bytes)) !== ALPINE_SHA256) {
    throw new Error("Downloaded Alpine rootfs failed SHA-256 verification.");
  }

  await files.put(ALPINE_KEY, bytes);

  return bytes;
};

const jsonOf = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.MutableJson));

const eventNameOf = Schema.decodeUnknownOption(
  Schema.String.check(Schema.isPattern(/^[a-zA-Z0-9._:-]{1,64}$/u)),
);

export type LinuxHost = {
  readonly storage: DurableObjectStorage;
  readonly files: R2Bucket;
  readonly querySql: (
    sql: string,
  ) =>
    | { readonly ok: true; readonly result: BoxSqlResult }
    | { readonly ok: false; readonly error: string };
  readonly emit: (event: string, data: string) => Promise<void>;
};

export type LinuxExecOutcome =
  | {
      readonly ok: true;
      readonly result: BoxExecResult;
      readonly flush: BoxLinuxFlush;
    }
  | {
      readonly ok: false;
      readonly error: string;
      readonly flush: BoxLinuxFlush;
      readonly reset: boolean;
    };

export const flushVm = async (vm: Pick<KernelInstance, "sync">, timeoutMs = SYNC_TIMEOUT) => {
  try {
    const confirmed = await vm.sync({ timeout: timeoutMs });

    return confirmed
      ? ({ outcome: "ok", at: Date.now() } satisfies BoxLinuxFlush)
      : ({
          outcome: "unconfirmed",
          at: Date.now(),
          detail: `vm.sync did not confirm within ${timeoutMs} ms`,
        } satisfies BoxLinuxFlush);
  } catch (error) {
    return {
      outcome: "error",
      at: Date.now(),
      detail: error instanceof Error ? error.message : String(error),
    } satisfies BoxLinuxFlush;
  }
};

const runLinuxExec = async (
  vm: KernelInstance,
  command: string,
  cwd?: string,
  timeoutMs = DEFAULT_EXEC_TIMEOUT,
) => {
  const signal = AbortSignal.timeout(timeoutMs);

  const running = vm.exec("sh", ["-c", command], cwd !== undefined ? { cwd, signal } : { signal });

  const cancelled = new Promise<"aborted">((resolve) => {
    const finish = () => {
      AbortSignal.timeout(CANCEL_GRACE).addEventListener("abort", () => resolve("aborted"), {
        once: true,
      });
    };

    if (signal.aborted) {
      finish();
    } else {
      signal.addEventListener("abort", finish, { once: true });
    }
  });

  try {
    const settled = await Promise.race([running, cancelled]);

    if (settled === "aborted" || signal.aborted) {
      void running.catch(() => undefined);
      await vm.stop({ code: 124, reason: "exec timed out" }).catch(() => undefined);

      return {
        ok: false,
        error: `Command timed out after ${timeoutMs} ms; guest process was killed and Linux VM was reset. Previously saved files survive; unflushed writes from this command may be lost.`,
        flush: { outcome: "skipped", at: Date.now(), detail: "exec timed out" },
        reset: true,
      } satisfies LinuxExecOutcome;
    }

    const combined =
      settled.stderr === ""
        ? settled.stdout
        : settled.stdout === ""
          ? settled.stderr
          : `${settled.stdout}${settled.stdout.endsWith("\n") ? "" : "\n"}${settled.stderr}`;

    const exit = settled.exitCode ?? -1;

    const output = clip(combined);

    const flush = await flushVm(vm);

    if (flush.outcome !== "ok") {
      const tail = output === "" ? "" : `\n${output}`;

      return {
        ok: false,
        error: `Command finished (exit ${exit}), but disk save was not confirmed (${flush.detail}); side effects may have occurred and changes may not survive a VM restart. Do not assume rollback.${tail}`,
        flush,
        reset: false,
      } satisfies LinuxExecOutcome;
    }

    return {
      ok: true,
      result: { exit, output } satisfies BoxExecResult,
      flush,
    } satisfies LinuxExecOutcome;
  } catch (error) {
    if (signal.aborted) {
      await vm.stop({ code: 124, reason: "exec timed out" }).catch(() => undefined);

      return {
        ok: false,
        error: `Command timed out after ${timeoutMs} ms; guest process was killed and Linux VM was reset. Previously saved files survive; unflushed writes from this command may be lost.`,
        flush: { outcome: "skipped", at: Date.now(), detail: "exec timed out" },
        reset: true,
      } satisfies LinuxExecOutcome;
    }

    const detail = error instanceof Error ? error.message : String(error);

    return {
      ok: false,
      error: detail,
      flush: { outcome: "skipped", at: Date.now(), detail },
      reset: false,
    } satisfies LinuxExecOutcome;
  }
};

export const bootLinuxVm = async (host: LinuxHost) => {
  const alpine = await loadAlpine(host.files);

  const bundled = bundledBoot(kernelWasm);

  if (bundled.datadisk === undefined) {
    throw new Error("unkernel.wasm is missing the unkernel.datadisk section.");
  }

  const distro = await DistroDisk.open(bufferDisk(alpine), { name: "alpine.erofs" });

  const dataDisk = await openSqlDataDisk(host.storage, bundled.datadisk);

  const instanceId = crypto.randomUUID();

  const bootedAt = Date.now();

  const vm: KernelInstance = await createKernel({
    kernel: kernelWasm,
    distro,
    disks: [dataDisk],
    net: workersNetBackend(),
    memoryMiB: MEMORY_MIB,
    jit: false,
    cpus: 1,
    commands: {
      "box-sql": async (ctx) => {
        const query = ctx.args.join(" ").trim();

        if (query === "") {
          const writer = ctx.stderr.getWriter();

          await writer.write(encoder.encode("usage: box-sql <sql>\n"));
          await writer.close();

          return 2;
        }

        const answer = host.querySql(query);

        if (!answer.ok) {
          const writer = ctx.stderr.getWriter();

          await writer.write(encoder.encode(`${answer.error}\n`));
          await writer.close();

          return 1;
        }

        return `${JSON.stringify(answer.result.rows, null, 2)}\n`;
      },
      "box-emit": async (ctx) => {
        const name = eventNameOf(ctx.args[0] ?? "");

        if (Option.isNone(name)) {
          const writer = ctx.stderr.getWriter();

          await writer.write(encoder.encode("usage: box-emit <event> [json]\n"));
          await writer.close();

          return 2;
        }

        const raw = ctx.args.slice(1).join(" ").trim();

        const payload = raw === "" ? "{}" : raw;

        if (payload.length > 4000 || Option.isNone(jsonOf(payload))) {
          const writer = ctx.stderr.getWriter();

          await writer.write(
            encoder.encode("box-emit: payload must be valid JSON <= 4000 chars\n"),
          );
          await writer.close();

          return 1;
        }

        await host.emit(name.value, payload);

        return `emitted ${name.value}\n`;
      },
    },
  });

  return {
    instanceId,
    bootedAt,
    vm,
    exec: async (command: string, cwd?: string, timeoutMs = DEFAULT_EXEC_TIMEOUT) =>
      runLinuxExec(vm, command, cwd, timeoutMs),
    spawn: () => vm.spawn("/bin/sh", [], { pty: true, cols: 100, rows: 30 }),
    sync: async () => flushVm(vm, SYNC_TIMEOUT),
    stop: async (reason = "box stopped") => {
      const flush = await flushVm(vm, SYNC_TIMEOUT);

      const exit = await vm.stop({ code: 0, reason });

      return { flush, exit };
    },
  };
};
