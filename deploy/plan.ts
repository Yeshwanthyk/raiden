import { Option, Predicate, Schema } from "effect";

export const WorkerName = Schema.String.check(
  Schema.isPattern(/^[a-z0-9](?:[a-z0-9-]{0,55}[a-z0-9])?$/u),
);

export const Email = Schema.String.check(Schema.isPattern(/^[^@\s]+@[^@\s]+\.[^@\s]+$/u));

export const ZoneName = Schema.String.check(
  Schema.isPattern(/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/u),
);

const SECRETS = ["ACCESS_TEAM_DOMAIN", "ACCESS_AUD", "ACCESS_EMAILS"] as const;

export const RAIDEN_CLASSES = ["Home", "Session"] as const;

const CONTAINERS = [
  {
    what: "sandbox",
    classes: ["Session", "Box", "Egress"],
    off: "off",
    without: 'no sessions: the token lacks "Containers: Edit", or the account has no Containers',
  },
  {
    what: "claude",
    classes: ["Claude"],
    off: "off",
    without: "no container: Claude subscription models need one",
  },
] as const;

export const imagesIn = (config: string) => {
  const found = CONTAINERS.flatMap(({ what, classes }) => {
    const pin = new RegExp(`registry\\.cloudflare\\.com/raiden/${what}@sha256:[0-9a-f]{64}`, "u");

    const image = pin.exec(config)?.[0];

    return image === undefined ? [] : [{ what, classes, image }];
  });

  return found.length === CONTAINERS.length ? found : null;
};

export type Images = NonNullable<ReturnType<typeof imagesIn>>;

export const names = (name: string) => ({
  script: name,
  bucket: `${name}-files`,
  access: name,
  preview: `${name}-preview`,
});

export type Preview = { readonly zone: string; readonly suffix: string };

export const previewOf = (name: string, zone: string) =>
  ({ zone, suffix: `-${names(name).preview}.${zone}` }) satisfies Preview;

export const previewHosts = (preview: Preview) => `*${preview.suffix}`;

export const previewRoute = (preview: Preview) => `${previewHosts(preview)}/*`;

export const recordComment = (name: string) => `raiden ${name} preview`;

export const workersUrl = (name: string, subdomain: string) =>
  `https://${name}.${subdomain}.workers.dev`;

export type App = {
  readonly id: string;
  readonly name: string;
  readonly aud: string | null;
  readonly workers: ReadonlyArray<string>;
  readonly domain: string | null;
};

export type Zoned = {
  readonly routes: ReadonlyArray<{ readonly id: string; readonly pattern: string }>;
  readonly domains: ReadonlyArray<{ readonly id: string; readonly hostname: string }>;
  readonly records: ReadonlyArray<string>;
  readonly wildcard: boolean;
};

export type Seen = {
  readonly script: { readonly tag: string; readonly classes: ReadonlyArray<string> } | null;
  readonly bucket: boolean;
  readonly apps: ReadonlyArray<App>;
  readonly containers: ReadonlyArray<string>;
  readonly zone: Zoned | null;
};

export const bypassZone = (name: string, app: App) =>
  [`*-${names(name).preview}.`, `${names(name).preview}.`].flatMap((prefix) =>
    app.name === names(name).preview &&
    app.domain?.startsWith(prefix) === true &&
    Schema.is(ZoneName)(app.domain.slice(prefix.length))
      ? [app.domain.slice(prefix.length)]
      : [],
  )[0] ?? null;

export const owned = (seen: Seen, name: string) => {
  const tag = seen.script?.tag ?? null;

  const ours = seen.apps.filter((app) => tag !== null && app.workers.includes(tag));

  const bypass = seen.apps.filter((app) => bypassZone(name, app) !== null);

  return {
    ours,
    bypass,
    foreign: seen.apps.filter(
      (app) =>
        (app.name === names(name).access && !ours.includes(app)) ||
        (app.name === names(name).preview && !bypass.includes(app)),
    ),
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
      message: `An Access app named ${foreign.map((app) => app.name).join(" and ")} already guards something other than raiden ${name}`,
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
  readonly images: Images | null;
  readonly preview: Preview | null;
};

export type Step = {
  readonly what:
    | "bucket"
    | "worker"
    | (typeof CONTAINERS)[number]["what"]
    | "preview"
    | "route"
    | "dns"
    | "access"
    | "secrets";
  readonly name: string;
  readonly action: "create" | "update" | "keep" | "set" | "skip";
  readonly detail: string;
};

const previewSteps = (target: Target, seen: Seen) => {
  const { preview } = target;

  if (preview === null) {
    return [
      {
        what: "preview",
        name: "off",
        action: "skip",
        detail: "workers.dev only: previews need a zone (raiden init --zone <your zone>)",
      },
    ] satisfies ReadonlyArray<Step>;
  }

  const ours = (seen.zone?.records.length ?? 0) > 0;

  return [
    {
      what: "route",
      name: previewRoute(preview),
      action: seen.zone?.routes.some((route) => route.pattern === previewRoute(preview))
        ? "keep"
        : "create",
      detail: "zone route for preview hosts",
    },
    {
      what: "dns",
      name: `*.${preview.zone}`,
      action: ours || seen.zone?.wildcard === true ? "keep" : "create",
      detail: ours
        ? "proxied wildcard record raiden made for preview hosts"
        : seen.zone?.wildcard === true
          ? "the zone's own wildcard record answers preview hosts; raiden leaves it alone"
          : "proxied wildcard record so preview hosts resolve",
    },
    {
      what: "access",
      name: names(target.name).preview,
      action: owned(seen, target.name).bypass.length > 0 ? "update" : "create",
      detail: `Access bypass for ${previewHosts(preview)}; raiden's signed links gate previews`,
    },
  ] satisfies ReadonlyArray<Step>;
};

const containerSteps = (target: Target, seen: Seen) =>
  CONTAINERS.map(({ what, classes, off, without }) => {
    const image = target.images?.find((each) => each.what === what)?.image;

    if (image === undefined) {
      return { what, name: off, action: "skip", detail: without } satisfies Step;
    }

    const running =
      seen.containers.length > 0 &&
      classes.some((each) => seen.script?.classes.includes(each) === true);

    return {
      what,
      name: classes.join(", "),
      action: running ? "update" : "create",
      detail: `container image ${image.slice(-71, -57)}…`,
    } satisfies Step;
  });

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
    ...containerSteps(target, seen),
    {
      what: "access",
      name: name.access,
      action: owned(seen, target.name).ours.length > 0 ? "update" : "create",
      detail: `Access app that admits only ${target.email}`,
    },
    ...previewSteps(target, seen),
    {
      what: "secrets",
      name: [...SECRETS, ...(target.preview === null ? [] : ["PREVIEW_SECRET"])].join(", "),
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

const Vars = Schema.Record(Schema.String, Schema.Json);

export const appHost = (name: string, preview: Preview) => `${name}.${preview.zone}`;

const varsOf = (built: Readonly<Record<string, Schema.Json>>, preview: Preview | null) => {
  const vars = Option.getOrElse(Schema.decodeUnknownOption(Vars)(built["vars"]), () => ({}));

  return preview === null ? vars : { ...vars, PREVIEW_SUFFIX: preview.suffix };
};

export const deployConfig = (
  built: Readonly<Record<string, Schema.Json>>,
  name: string,
  images: Images | null,
  preview: Preview | null,
) => ({
  ...built,
  name,
  topLevelName: name,
  workers_dev: preview === null,
  preview_urls: false,
  routes:
    preview === null
      ? []
      : [
          { pattern: appHost(name, preview), custom_domain: true },
          { pattern: `${appHost(name, preview)}/*`, zone_name: preview.zone },
          { pattern: previewRoute(preview), zone_name: preview.zone },
        ],
  vars: { SUBTITLE_MODEL: "@cf/ibm-granite/granite-4.0-h-micro", ...varsOf(built, preview) },
  r2_buckets: [{ binding: "FILES", bucket_name: names(name).bucket }],
  containers:
    images?.flatMap(({ classes, image }) =>
      classes.map((class_name) => ({
        class_name,
        scheduling_policy: "durable_object",
        images: { app: { image } },
      })),
    ) ?? [],
});

const Built = Schema.Struct({
  name: Schema.String,
  routes: Schema.optional(
    Schema.Array(
      Schema.Union([
        Schema.String,
        Schema.Struct({
          pattern: Schema.String,
          custom_domain: Schema.optional(Schema.Boolean),
          zone_name: Schema.optional(Schema.String),
        }),
      ]),
    ),
  ),
  vars: Schema.optional(Schema.Struct({ PREVIEW_SUFFIX: Schema.optional(Schema.String) })),
});

export const builtOf = Schema.decodeUnknownOption(Built);

export const routeHost = (built: typeof Built.Type) =>
  built.routes?.flatMap((route) =>
    !Predicate.isString(route) && route.custom_domain === true ? [route.pattern] : [],
  )[0] ?? null;

export const builtPreview = (built: typeof Built.Type) => {
  const suffix = built.vars?.PREVIEW_SUFFIX;

  const zone = built.routes?.flatMap((route) =>
    !Predicate.isString(route) &&
    route.zone_name !== undefined &&
    suffix !== undefined &&
    route.pattern === `*${suffix}/*`
      ? [route.zone_name]
      : [],
  )[0];

  return suffix === undefined || zone === undefined ? null : ({ zone, suffix } satisfies Preview);
};
