import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { NodeServices } from "@effect/platform-node";
import { Effect, FileSystem, Schema } from "effect";
import { WorkerName, ZoneName } from "../deploy/plan.ts";
import { failure } from "./client.ts";

export const Config = Schema.Struct({
  name: WorkerName,
  accountId: Schema.String.check(Schema.isPattern(/^[a-f0-9]{32}$/u)),
  url: Schema.String.check(Schema.isPattern(/^https:\/\/[a-z0-9.-]+$/u)),
  sandbox: Schema.optional(Schema.Literals(["container", "worker-shell", "off"])),
  zone: Schema.optional(ZoneName),
});

export type Config = typeof Config.Type;

export const configPath =
  process.env["RAIDEN_CONFIG"] ??
  join(process.env["XDG_CONFIG_HOME"] ?? join(homedir(), ".config"), "raiden", "config.json");

const configOf = Schema.decodeUnknownEffect(Schema.fromJsonString(Config));

export const readConfig = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;

  if (!(yield* fs.exists(configPath))) {
    return undefined;
  }

  return yield* configOf(yield* fs.readFileString(configPath));
}).pipe(
  Effect.provide(NodeServices.layer),
  Effect.mapError(() =>
    failure("setup", `${configPath} is not a valid raiden config`, "raiden init --name <name>", 3),
  ),
);

export const writeConfig = (config: Config) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;

    yield* fs.makeDirectory(dirname(configPath), { recursive: true });
    yield* fs.writeFileString(configPath, `${JSON.stringify(config, null, 2)}\n`);
  }).pipe(
    Effect.provide(NodeServices.layer),
    Effect.mapError(() => failure("setup", `Could not write ${configPath}`, "raiden init", 3)),
  );

export const removeConfig = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;

  yield* fs.remove(configPath, { force: true });
}).pipe(
  Effect.provide(NodeServices.layer),
  Effect.mapError(() => failure("setup", `Could not remove ${configPath}`, "raiden destroy", 3)),
);
