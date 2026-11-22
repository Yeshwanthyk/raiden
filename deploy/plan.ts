import { Predicate, Schema } from "effect";

export const WorkerName = Schema.String.check(
  Schema.isPattern(/^[a-z0-9](?:[a-z0-9-]{0,55}[a-z0-9])?$/u),
);

export const SECRETS = ["ACCESS_TEAM_DOMAIN", "ACCESS_AUD", "ACCESS_EMAILS"] as const;

export const names = (name: string) => ({ script: name, bucket: `${name}-files`, access: name });

export const workersUrl = (name: string, subdomain: string) =>
  `https://${name}.${subdomain}.workers.dev`;

export type Found = {
  readonly script: boolean;
  readonly bucket: boolean;
  readonly access: boolean;
};

export type Target = {
  readonly name: string;
  readonly account: string;
  readonly url: string;
  readonly email: string;
  readonly containers: number;
};

export type Step = {
  readonly what: "bucket" | "worker" | "access" | "secrets" | "containers";
  readonly name: string;
  readonly action: "create" | "update" | "keep" | "set" | "skip";
  readonly detail: string;
};

export const plan = (target: Target, found: Found) => {
  const name = names(target.name);

  const steps: ReadonlyArray<Step> = [
    {
      what: "bucket",
      name: name.bucket,
      action: found.bucket ? "keep" : "create",
      detail: "R2 bucket for session files",
    },
    {
      what: "worker",
      name: name.script,
      action: found.script ? "update" : "create",
      detail: target.url,
    },
    {
      what: "access",
      name: name.access,
      action: found.access ? "update" : "create",
      detail: `Access app that admits only ${target.email}`,
    },
    {
      what: "secrets",
      name: SECRETS.join(", "),
      action: "set",
      detail: `Worker secrets on ${name.script}`,
    },
    {
      what: "containers",
      name: "-",
      action: "skip",
      detail:
        target.containers === 0
          ? "none in this build"
          : `${target.containers} in this build; deployed by wrangler`,
    },
  ];

  return steps;
};

export const deployConfig = (built: Readonly<Record<string, Schema.Json>>, name: string) => ({
  ...built,
  name,
  topLevelName: name,
  workers_dev: true,
  preview_urls: false,
  routes: [],
  r2_buckets: [{ binding: "FILES", bucket_name: names(name).bucket }],
});

export const containersIn = (built: Readonly<Record<string, Schema.Json>>) => {
  const containers = built["containers"];

  return Array.isArray(containers) ? containers.length : 0;
};

export const planLines = (steps: ReadonlyArray<Step>) =>
  steps.map(
    (step) => `${step.action.padEnd(6)} ${step.what.padEnd(10)} ${step.name}  ${step.detail}`,
  );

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
