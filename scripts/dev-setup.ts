import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { Option, Schema } from "effect";

const root = join(import.meta.dirname, "..");

const devVars = join(root, ".dev.vars");

const configPath =
  process.env["RAIDEN_CONFIG"] ??
  join(process.env["XDG_CONFIG_HOME"] ?? join(homedir(), ".config"), "raiden", "config.json");

const Config = Schema.fromJsonString(
  Schema.Struct({
    name: Schema.String,
    accountId: Schema.String,
    url: Schema.String,
  }),
);

const runQuiet = (command: string, args: ReadonlyArray<string>) => {
  try {
    return {
      ok: true,
      out: execFileSync(command, [...args], {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
      }).trim(),
    };
  } catch {
    return { ok: false, out: "" };
  }
};

if (!existsSync(devVars)) {
  const email = runQuiet("git", ["config", "user.email"]).out || "you@example.com";

  writeFileSync(devVars, `RAIDEN_DEV=1\nRAIDEN_DEV_EMAIL=${email}\nACCESS_EMAILS=${email}\n`);
  console.log(`created .dev.vars for ${email}`);
} else {
  console.log("ok .dev.vars already present");
}

const gh = runQuiet("gh", ["auth", "token"]);

console.log(`${gh.ok && gh.out !== "" ? "ok" : "MISSING"} gh auth (needed for repo/PR E2E)`);

const wrangler = runQuiet("pnpm", ["exec", "wrangler", "whoami"]);

console.log(
  `${wrangler.ok ? "ok" : "MISSING"} wrangler login (needed for remote Workers AI in pnpm dev)`,
);

const config = existsSync(configPath)
  ? Schema.decodeUnknownOption(Config)(readFileSync(configPath, "utf8"))
  : Option.none();

if (Option.isSome(config)) {
  const access = runQuiet("cloudflared", ["access", "token", `-app=${config.value.url}`]);

  console.log(
    `${access.ok && access.out !== "" ? "ok" : "MISSING"} cloudflared Access token for ${config.value.url}`,
  );
} else {
  console.log(`skip cloud config (${configPath} not found)`);
}

const keychain = runQuiet("security", ["find-generic-password", "-s", "scotty-cloudflare", "-w"]);

console.log(
  `${keychain.ok && keychain.out !== "" ? "ok" : "optional"} keychain scotty-cloudflare (needed for deploy/redeploy)`,
);

console.log(
  [
    "",
    "Next:",
    "  pnpm dev                      # start local dev server",
    "  pnpm verify:smoke             # fast local E2E smoke test (~5s)",
    "  pnpm verify:dev --only smoke  # fast cloud E2E smoke test against raiden-dev",
    "  pnpm logs                     # live Cloudflare Worker + DO logs",
  ].join("\n"),
);
