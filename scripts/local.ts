import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { Schema } from "effect";
import type { V4MiniflareOptions, V4ModuleDefinition, V4WorkerOptions } from "miniflare";

const root = join(import.meta.dirname, "..");

const WranglerConfig = Schema.Struct({
  main: Schema.String,
  compatibility_date: Schema.String,
  compatibility_flags: Schema.optional(Schema.Array(Schema.String)),
  durable_objects: Schema.Struct({
    bindings: Schema.Array(Schema.Struct({ name: Schema.String, class_name: Schema.String })),
  }),
  r2_buckets: Schema.optional(
    Schema.Array(Schema.Struct({ binding: Schema.String, bucket_name: Schema.String })),
  ),
  worker_loaders: Schema.optional(Schema.Array(Schema.Struct({ binding: Schema.String }))),
  ai: Schema.optional(Schema.Struct({ binding: Schema.String })),
  browser: Schema.optional(Schema.Struct({ binding: Schema.String })),
  version_metadata: Schema.optional(Schema.Struct({ binding: Schema.String })),
  assets: Schema.Struct({
    binding: Schema.String,
    directory: Schema.String,
    not_found_handling: Schema.optional(
      Schema.Literals(["single-page-application", "404-page", "none"]),
    ),
    run_worker_first: Schema.optional(Schema.Boolean),
  }),
});

export const r2Buckets = (buckets: (typeof WranglerConfig.Type)["r2_buckets"]) =>
  Object.fromEntries((buckets ?? []).map((bucket) => [bucket.binding, bucket.bucket_name]));

export const parseEnv = (text: string) => {
  const vars: Record<string, string> = {};

  for (const raw of text.split(/\r?\n/u)) {
    const line = raw.trim();
    const at = line.indexOf("=");

    if (line === "" || line.startsWith("#") || at <= 0) {
      continue;
    }

    let value = line.slice(at + 1).trim();
    const quote = value[0];

    if (value.length >= 2 && (quote === '"' || quote === "'") && value.endsWith(quote)) {
      value = value.slice(1, -1);
    }

    vars[line.slice(0, at).trim()] = value;
  }

  return vars;
};

const lsof = (args: Array<string>) => {
  const result = spawnSync("lsof", args, { encoding: "utf8" });

  if (result.error !== undefined) {
    throw new Error(
      `raiden local needs lsof to check open ports and state: ${result.error.message}`,
    );
  }

  if (result.status !== 0 && result.status !== 1) {
    throw new Error(`lsof failed: ${result.stderr.trim() || result.stdout.trim()}`);
  }

  return [
    ...new Set(
      result.stdout
        .trim()
        .split(/\s+/u)
        .filter((pid) => pid !== ""),
    ),
  ];
};

const guard = (state: string, port: number) => {
  const pids = lsof(["-nP", "-t", `-iTCP:${port}`, "-sTCP:LISTEN"]);

  if (pids.length > 0) {
    throw new Error(
      `Port ${port} is already in use by PID ${pids.join(", ")}. Stop that process or pass --port <port>.`,
    );
  }

  if (!existsSync(state)) {
    return;
  }

  const users = lsof(["-nP", "-t", "+D", state]);

  if (users.length > 0) {
    throw new Error(
      `State directory ${state} is open by PID ${users.join(", ")}. Stop that process or set RAIDEN_LOCAL_STATE to another directory.`,
    );
  }
};

const captureError = () =>
  new Error(
    "Miniflare did not capture a workerd config (missing or empty). Run pnpm local:dev to use Vite development instead.",
  );

const generate = async (base: string, state: string, priv: string, check: () => void) => {
  const dir = join(base, "dist", "raiden");

  const config = Schema.decodeUnknownSync(Schema.fromJsonString(WranglerConfig))(
    readFileSync(join(dir, "wrangler.json"), "utf8"),
  );

  const configPath = join(priv, "config.bin");
  const releasePath = join(priv, "release");
  const capturePath = join(base, ".wrangler", "tmp", "raiden-local-capture.sh");

  const capture =
    '#!/bin/sh\numask 077\ncat > "$RAIDEN_LOCAL_CONFIG.tmp"\nmv "$RAIDEN_LOCAL_CONFIG.tmp" "$RAIDEN_LOCAL_CONFIG"\nwhile kill -0 "$PPID" 2>/dev/null && [ ! -f "$RAIDEN_LOCAL_RELEASE" ]; do sleep 0.02; done\n';

  mkdirSync(dirname(capturePath), { recursive: true, mode: 0o700 });

  if (!existsSync(capturePath) || readFileSync(capturePath, "utf8") !== capture) {
    writeFileSync(capturePath, capture, { mode: 0o700 });
    chmodSync(capturePath, 0o700);
  }

  process.env.MINIFLARE_WORKERD_PATH = capturePath;
  process.env.RAIDEN_LOCAL_CONFIG = configPath;
  process.env.RAIDEN_LOCAL_RELEASE = releasePath;
  const require = createRequire(import.meta.resolve("wrangler"));
  const workerd = require.resolve("workerd/bin/workerd");

  const { Miniflare, convertV4MiniflareOptions, Log, LogLevel } = await import("miniflare");

  const envPath = join(base, ".dev.vars");
  const devVars = existsSync(envPath) ? parseEnv(readFileSync(envPath, "utf8")) : {};

  const bindings = {
    ...devVars,
    RAIDEN_DEV: "1",
    RAIDEN_DEV_EMAIL: "local@localhost",
    ACCESS_EMAILS: "local@localhost",
    RAIDEN_LOCAL: "1",
  };

  const assets = join(dir, "assets");
  const modules: Array<V4ModuleDefinition> = [{ type: "ESModule", path: join(dir, config.main) }];

  for (const name of readdirSync(assets)) {
    if (name.endsWith(".js") || name.endsWith(".mjs")) {
      modules.push({ type: "ESModule", path: join(assets, name) });
    } else if (name.endsWith(".wasm")) {
      modules.push({ type: "CompiledWasm", path: join(assets, name) });
    }
  }

  const worker: V4WorkerOptions = {
    name: "raiden",
    compatibilityDate: config.compatibility_date,
    compatibilityFlags: [...(config.compatibility_flags ?? [])],
    modulesRoot: dir,
    modules,
    bindings,
    durableObjects: Object.fromEntries(
      config.durable_objects.bindings.map((binding) => [
        binding.name,
        { className: binding.class_name, useSQLite: true },
      ]),
    ),
    r2Buckets: r2Buckets(config.r2_buckets),
    workerLoaders: Object.fromEntries(
      (config.worker_loaders ?? []).map((loader) => [loader.binding, {}]),
    ),
    assets: {
      directory: resolve(dir, config.assets.directory),
      binding: config.assets.binding,
      run_worker_first: config.assets.run_worker_first ?? false,
      routerConfig: { has_user_worker: true, invoke_user_worker_ahead_of_assets: true },
      assetConfig: { not_found_handling: config.assets.not_found_handling ?? "none" },
    },
  };

  if (config.version_metadata !== undefined) {
    worker.versionMetadata = config.version_metadata.binding;
  }

  if (config.ai !== undefined) {
    worker.ai = { binding: config.ai.binding };
  }

  if (config.browser !== undefined) {
    worker.browserRendering = { binding: config.browser.binding };
  }

  const options: V4MiniflareOptions = {
    host: "127.0.0.1",
    port: 0,
    log: new Log(LogLevel.NONE),
    logRequests: false,
    resourcePersistencePath: join(priv, "state", "v3"),
    workers: [worker],
  };

  const mf = new Miniflare(convertV4MiniflareOptions(options));
  mf.ready.catch(() => undefined);
  const deadline = Date.now() + 15_000;

  while (!(existsSync(configPath) && statSync(configPath).size > 0)) {
    if (Date.now() > deadline) {
      throw captureError();
    }

    await new Promise<void>((done) => {
      setTimeout(done, 20);
    });
  }

  chmodSync(configPath, 0o600);
  check();
  const v3 = join(state, "v3");
  const tempV3 = join(priv, "state", "v3");
  mkdirSync(state, { recursive: true, mode: 0o700 });
  mkdirSync(tempV3, { recursive: true, mode: 0o700 });

  for (const name of ["cache", "do", "r2"]) {
    mkdirSync(join(v3, name), { recursive: true, mode: 0o700 });
    rmSync(join(tempV3, name), { recursive: true, force: true });
    symlinkSync(join(v3, name), join(tempV3, name));
  }

  writeFileSync(releasePath, "", { mode: 0o600 });
  writeSync(1, `${workerd}\t${configPath}\n`);
  process.removeAllListeners("exit");
  process.exit(0);
};

const prepare = async (base: string, state: string, port: number, priv: string) => {
  guard(state, port);
  await generate(base, state, priv, () => guard(state, port));
};

if (process.argv[1] === import.meta.filename) {
  const [command, state, port, priv] = process.argv.slice(2);

  if (command !== "prepare" || state === undefined || port === undefined || priv === undefined) {
    console.error("Usage: node scripts/local.ts prepare <state> <port> <private-dir>");
    process.exit(2);
  }

  try {
    await prepare(root, resolve(state), Number(port), priv);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}
