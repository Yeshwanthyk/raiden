import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { setTimeout as pause } from "node:timers/promises";
import { Schema } from "effect";
import { unstable_readConfig } from "wrangler";

const NAME = "raiden-dev";

const API = "https://api.cloudflare.com/client/v4";

const root = join(import.meta.dirname, "..");

const required = (key: string) => {
  const value = process.env[key];

  if (!value) {
    throw new Error(`deploy/access.ts needs ${key}; see docs/setup.md.`);
  }

  return value;
};

const token = required("CLOUDFLARE_API_TOKEN");

const account = required("CLOUDFLARE_ACCOUNT_ID");

const email = required("RAIDEN_OWNER_EMAIL");

const url = new URL(required("RAIDEN_URL")).origin;

const Outcome = Schema.fromJsonString(
  Schema.Struct({
    success: Schema.Boolean,
    errors: Schema.Array(Schema.Struct({ code: Schema.Number, message: Schema.String })),
  }),
);

const Scripts = Schema.fromJsonString(
  Schema.Struct({ result: Schema.Array(Schema.Struct({ id: Schema.String, tag: Schema.String })) }),
);

const Apps = Schema.fromJsonString(
  Schema.Struct({
    result: Schema.Array(Schema.Struct({ id: Schema.String, name: Schema.String })),
  }),
);

const App = Schema.fromJsonString(
  Schema.Struct({ result: Schema.Struct({ id: Schema.String, aud: Schema.String }) }),
);

const call = async (method: string, path: string, body?: string) => {
  const response = await fetch(`${API}/accounts/${account}${path}`, {
    method,
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: body ?? null,
  });

  const text = await response.text();
  const outcome = Schema.decodeUnknownSync(Outcome)(text);

  if (!outcome.success) {
    const errors = outcome.errors.map((error) => `${error.code} ${error.message}`).join("; ");

    throw new Error(`${method} ${path} answered ${response.status}: ${errors}`);
  }

  return text;
};

const scripts = Schema.decodeUnknownSync(Scripts)(await call("GET", "/workers/scripts"));

const workerId = scripts.result.find((script) => script.id === NAME)?.tag;

if (workerId === undefined) {
  throw new Error(`Worker ${NAME} does not exist yet; run wrangler deploy first.`);
}

const apps = Schema.decodeUnknownSync(Apps)(await call("GET", "/access/apps"));

const found = apps.result.find((app) => app.name === NAME)?.id;

const app = JSON.stringify({
  type: "self_hosted",
  name: NAME,
  session_duration: "720h",
  destinations: [
    { type: "worker", worker_id: workerId },
    { type: "preview_worker", worker_id: workerId },
  ],
  policies: [{ decision: "allow", include: [{ email: { email } }] }],
});

const saved = Schema.decodeUnknownSync(App)(
  found === undefined
    ? await call("POST", "/access/apps", app)
    : await call("PUT", `/access/apps/${found}`, app),
);

process.stdout.write(`Access app ${NAME} ${found === undefined ? "created" : "updated"}\n`);

const PreviewVars = Schema.Struct({ PREVIEW_SUFFIX: Schema.String });

const previewOrigin = async () => {
  const config = unstable_readConfig({ config: join(root, "wrangler.jsonc"), env: "dev" });

  const host = `*${Schema.decodeUnknownSync(PreviewVars)(config.vars).PREVIEW_SUFFIX}`;

  const name = `${NAME}-preview`;

  const existing = apps.result.find((each) => each.name === name)?.id;

  const bypass = JSON.stringify({
    type: "self_hosted",
    name,
    domain: host,
    destinations: [{ type: "public", uri: host }],
    session_duration: "24h",
    policies: [{ decision: "bypass", include: [{ everyone: {} }] }],
  });

  await (existing === undefined
    ? call("POST", "/access/apps", bypass)
    : call("PUT", `/access/apps/${existing}`, bypass));

  process.stdout.write(
    `Access app ${name} ${existing === undefined ? "created" : "updated"}: ${host} bypasses Access; the Worker's signed preview link and cookie gate it\n`,
  );
};

await previewOrigin();

const teamOf = async () => {
  let foreign = false;

  for (let attempt = 1; attempt <= 60; attempt += 1) {
    const response = await fetch(`${url}/api/health`, { redirect: "manual" });
    const location = response.headers.get("location");
    const login = location === null ? undefined : new URL(location);
    const kid = login?.searchParams.get("kid");

    if (login?.host.endsWith(".cloudflareaccess.com") && kid === saved.result.aud) {
      return login.host;
    }

    foreign = Boolean(login?.host.endsWith(".cloudflareaccess.com") && kid);
    await pause(2000);
  }

  throw new Error(
    foreign
      ? `${url} is behind another Access app, not ${NAME}: another Worker's route captures the host.`
      : `Access isn't answering in front of ${url} yet; run this again.`,
  );
};

const team = await teamOf();

execFileSync(
  "pnpm",
  ["exec", "wrangler", "secret", "bulk", "--config", "wrangler.jsonc", "--env", "dev"],
  {
    cwd: root,
    input: JSON.stringify({
      ACCESS_TEAM_DOMAIN: team,
      ACCESS_AUD: saved.result.aud,
      ACCESS_EMAILS: email,
      PREVIEW_SECRET: Array.from(crypto.getRandomValues(new Uint8Array(32)), (byte) =>
        byte.toString(16).padStart(2, "0"),
      ).join(""),
    }),
    stdio: ["pipe", "inherit", "inherit"],
  },
);

process.stdout.write(`Access is in front of ${url}; secrets set on ${NAME}\n`);
