import { Option, Predicate, Schema } from "effect";

export const WorkerName = Schema.String.check(
  Schema.isPattern(/^[a-z0-9](?:[a-z0-9-]{0,55}[a-z0-9])?$/u),
);

export const Email = Schema.String.check(Schema.isPattern(/^[^@\s]+@[^@\s]+\.[^@\s]+$/u));

const SECRETS = ["ACCESS_TEAM_DOMAIN", "ACCESS_AUD", "ACCESS_EMAILS"] as const;

export const RAIDEN_CLASSES = ["Home", "Session"] as const;

export const SANDBOX_IMAGE = /registry\.cloudflare\.com\/raiden\/sandbox@sha256:[0-9a-f]{64}/u;

export const names = (name: string) => ({ script: name, bucket: `${name}-files`, access: name });

export const workersUrl = (name: string, subdomain: string) =>
  `https://${name}.${subdomain}.workers.dev`;

export type App = {
  readonly id: string;
  readonly name: string;
  readonly aud: string | null;
  readonly workers: ReadonlyArray<string>;
};

export type Seen = {
  readonly script: { readonly tag: string; readonly classes: ReadonlyArray<string> } | null;
  readonly bucket: boolean;
  readonly apps: ReadonlyArray<App>;
  readonly containers: ReadonlyArray<string>;
};

export const owned = (seen: Seen, name: string) => {
  const tag = seen.script?.tag ?? null;

  const ours = seen.apps.filter((app) => tag !== null && app.workers.includes(tag));

  return {
    ours,
    foreign: seen.apps.filter((app) => app.name === names(name).access && !ours.includes(app)),
    raiden:
      seen.script !== null &&
      RAIDEN_CLASSES.every((each) => seen.script?.classes.includes(each) === true),
  };
};

export const refusal = (
  command: "init" | "destroy",
  name: string,
  seen: Seen,
  trusted: { readonly configured: boolean; readonly force: boolean },
) => {
  const { foreign, raiden } = owned(seen, name);

  if (command === "init" && foreign.length > 0) {
    return Option.some({
      message: `An Access app named ${name} already guards something other than the Worker ${name}`,
      hint: "Pick another --name, or remove that Access app in Zero Trust first",
      confirm: false,
    });
  }

  if (command === "destroy" && !trusted.configured && !trusted.force) {
    return Option.some({
      message: `This machine did not set up ${name}`,
      hint: `raiden destroy --name ${name} --force removes it anyway`,
      confirm: false,
    });
  }

  if (seen.script !== null && !raiden && !trusted.force) {
    return Option.some({
      message: `The Worker ${name} is not raiden: it has no Home and Session objects`,
      hint: `Pick another --name, or pass --force to ${command === "init" ? "deploy over" : "remove"} it`,
      confirm: command === "init",
    });
  }

  return Option.none();
};

export type Target = {
  readonly name: string;
  readonly url: string;
  readonly email: string;
  readonly image: string | null;
};

export type Step = {
  readonly what: "bucket" | "worker" | "sandbox" | "access" | "secrets";
  readonly name: string;
  readonly action: "create" | "update" | "keep" | "set" | "skip";
  readonly detail: string;
};

export const plan = (target: Target, seen: Seen) => {
  const name = names(target.name);

  const steps: ReadonlyArray<Step> = [
    {
      what: "bucket",
      name: name.bucket,
      action: seen.bucket ? "keep" : "create",
      detail: "R2 bucket for session files",
    },
    {
      what: "worker",
      name: name.script,
      action: seen.script === null ? "create" : "update",
      detail: target.url,
    },
    {
      what: "sandbox",
      name: target.image === null ? "worker-shell" : "Session",
      action: target.image === null ? "skip" : seen.containers.length > 0 ? "update" : "create",
      detail:
        target.image === null
          ? 'no container: the token lacks "Containers: Edit", or the account has no Containers'
          : `container image ${target.image.slice(-71, -57)}…`,
    },
    {
      what: "access",
      name: name.access,
      action: owned(seen, target.name).ours.length > 0 ? "update" : "create",
      detail: `Access app that admits only ${target.email}`,
    },
    {
      what: "secrets",
      name: SECRETS.join(", "),
      action: "set",
      detail: `Worker secrets on ${name.script}`,
    },
  ];

  return steps;
};

export const planLines = (steps: ReadonlyArray<Step>) =>
  steps.map(
    (step) => `${step.action.padEnd(6)} ${step.what.padEnd(7)} ${step.name}  ${step.detail}`,
  );

export const accessLogin = (location: string | null) => {
  const login = location !== null && URL.canParse(location) ? new URL(location) : null;

  return login?.host.endsWith(".cloudflareaccess.com") === true
    ? Option.some({ host: login.host, kid: login.searchParams.get("kid") })
    : Option.none();
};

export const deployConfig = (
  built: Readonly<Record<string, Schema.Json>>,
  name: string,
  image: string | null,
) => ({
  ...built,
  name,
  topLevelName: name,
  workers_dev: true,
  preview_urls: false,
  routes: [],
  r2_buckets: [{ binding: "FILES", bucket_name: names(name).bucket }],
  containers:
    image === null
      ? []
      : [
          {
            class_name: "Session",
            scheduling_policy: "durable_object",
            images: { app: { image } },
          },
        ],
});

const Built = Schema.Struct({
  name: Schema.String,
  routes: Schema.optional(
    Schema.Array(
      Schema.Union([
        Schema.String,
        Schema.Struct({ pattern: Schema.String, custom_domain: Schema.optional(Schema.Boolean) }),
      ]),
    ),
  ),
});

export const builtOf = Schema.decodeUnknownOption(Built);

export const routeHost = (built: typeof Built.Type) =>
  built.routes?.flatMap((route) =>
    !Predicate.isString(route) && route.custom_domain === true ? [route.pattern] : [],
  )[0] ?? null;
