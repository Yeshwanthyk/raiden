import { listAccounts } from "@distilled.cloud/cloudflare/accounts";
import { Credentials, formatHeaders, fromApiToken } from "@distilled.cloud/cloudflare/Credentials";
import { createRecord, deleteRecord, listRecords } from "@distilled.cloud/cloudflare/dns";
import { listNamespaces } from "@distilled.cloud/cloudflare/durable-objects";
import {
  createBucket,
  deleteBucket,
  deleteObjects,
  getBucket,
  listBuckets,
  listObjects,
} from "@distilled.cloud/cloudflare/r2";
import {
  deleteDomain,
  deleteRoute,
  deleteScript,
  getSubdomain,
  listDomains,
  listRoutes,
  listScripts,
  putScriptSecret,
} from "@distilled.cloud/cloudflare/workers";
import { listZones } from "@distilled.cloud/cloudflare/zones";
import {
  createAccessApplicationForAccount,
  deleteAccessApplicationForAccount,
  listAccessApplicationsForAccount,
  updateAccessApplicationForAccount,
} from "@distilled.cloud/cloudflare/zero-trust";
import { Data, Effect, Layer, Option, Predicate, Schedule, Schema, Stream } from "effect";
import type { Redacted } from "effect";
import { FetchHttpClient, HttpClient, HttpClientResponse } from "effect/http";
import { accessLogin, names, owned, previewHosts, recordComment } from "./plan.ts";
import type { App, Preview, Seen, Zoned } from "./plan.ts";

export const cloudflareLayer = (token: Redacted.Redacted<string>) =>
  Layer.merge(fromApiToken({ apiToken: token }), FetchHttpClient.layer);

export const PERMISSIONS = {
  accounts: "Account Settings: Read",
  worker: "Workers Scripts: Edit",
  bucket: "Workers R2 Storage: Edit",
  access: "Access: Apps and Policies: Edit",
  containers: "Containers: Edit",
  zone: "Zone: Read",
  routes: "Workers Routes: Edit",
  dns: "DNS: Edit",
} as const;

export class Refused extends Data.TaggedError("Refused")<{
  readonly step: keyof typeof PERMISSIONS;
  readonly cause: string;
}> {}

export class AccessNotReady extends Data.TaggedError("AccessNotReady")<{
  readonly message: string;
}> {}

const as =
  (step: keyof typeof PERMISSIONS) =>
  <A, E extends { readonly _tag: string }, R>(effect: Effect.Effect<A, E, R>) =>
    effect.pipe(Effect.mapError((error) => new Refused({ step, cause: error._tag })));

export const tokenPage = () => {
  const permissions = [
    ["account_settings", "read"],
    ["workers_scripts", "edit"],
    ["workers_r2", "edit"],
    ["access", "edit"],
    ["zone", "read"],
    ["workers_routes", "edit"],
    ["dns", "edit"],
  ].map(([key, type]) => ({ key, type }));

  const url = new URL("https://dash.cloudflare.com/profile/api-tokens");

  url.searchParams.set("permissionGroupKeys", JSON.stringify(permissions));
  url.searchParams.set("accountId", "*");
  url.searchParams.set("zoneId", "all");
  url.searchParams.set("name", "raiden");

  return url.toString();
};

export const accounts = listAccounts.items({}).pipe(
  Stream.map((account) => ({ id: account.id, name: account.name })),
  Stream.runCollect,
  Effect.map((all) => [...all]),
  as("accounts"),
);

export const subdomain = (accountId: string) =>
  getSubdomain({ accountId }).pipe(
    Effect.map((found) => found.subdomain),
    Effect.catchTag("SubdomainNotFound", () => Effect.succeed(null)),
    as("worker"),
  );

export const permissions = (accountId: string) =>
  Effect.all(
    [
      listScripts({ accountId }).pipe(as("worker")),
      listBuckets({ accountId }).pipe(as("bucket")),
      listAccessApplicationsForAccount({ accountId }).pipe(as("access")),
    ],
    { concurrency: "unbounded", discard: true },
  );

const script = (accountId: string, name: string) =>
  listScripts.items({ accountId }).pipe(
    Stream.filter((candidate) => candidate.id === name),
    Stream.runCollect,
    Effect.map((all) => [...all][0]?.tag ?? null),
    as("worker"),
  );

const namespaces = (accountId: string, name: string) =>
  listNamespaces.items({ accountId }).pipe(
    Stream.filter((namespace) => namespace.script === name),
    Stream.runCollect,
    Effect.map((all) => [...all]),
    as("worker"),
  );

const Applications = Schema.Struct({
  result: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      durable_objects: Schema.optional(Schema.Struct({ namespace_id: Schema.String })),
    }),
  ),
});

const containersApi = (accountId: string, path: string, method: "GET" | "DELETE") =>
  Effect.gen(function* () {
    const resolved = yield* yield* Credentials;
    const client = HttpClient.filterStatusOk(yield* HttpClient.HttpClient);
    const url = `${resolved.apiBaseUrl}/accounts/${accountId}/containers/${path}`;
    const options = { headers: formatHeaders(resolved) };

    return yield* method === "GET" ? client.get(url, options) : client.del(url, options);
  });

export const containersAllowed = (accountId: string) =>
  containersApi(accountId, "me", "GET").pipe(
    Effect.as(true),
    Effect.catch(() => Effect.succeed(false)),
  );

const containerApps = (accountId: string, namespaceIds: ReadonlyArray<string>) =>
  namespaceIds.length === 0
    ? Effect.succeed([])
    : containersApi(accountId, "applications", "GET").pipe(
        Effect.flatMap(HttpClientResponse.schemaBodyJson(Applications)),
        Effect.map((found) =>
          found.result.flatMap((app) =>
            app.durable_objects !== undefined &&
            namespaceIds.includes(app.durable_objects.namespace_id)
              ? [app.id]
              : [],
          ),
        ),
        Effect.catch(() => Effect.succeed([])),
      );

const apps = (accountId: string) =>
  listAccessApplicationsForAccount.items({ accountId }).pipe(
    Stream.runCollect,
    Effect.map((all) =>
      [...all].flatMap((app) =>
        app.id === undefined || app.id === null
          ? []
          : [
              {
                id: app.id,
                name: app.name ?? "",
                aud: app.aud ?? null,
                domain: "domain" in app && Predicate.isString(app.domain) ? app.domain : null,
                workers:
                  "destinations" in app
                    ? (app.destinations ?? []).flatMap((destination) =>
                        Predicate.hasProperty(destination, "workerId") &&
                        Predicate.isString(destination.workerId)
                          ? [destination.workerId]
                          : [],
                      )
                    : [],
              } satisfies App,
            ],
      ),
    ),
    as("access"),
  );

const bucketExists = (accountId: string, bucketName: string) =>
  getBucket({ accountId, bucketName }).pipe(
    Effect.as(true),
    Effect.catchTag("NoSuchBucket", () => Effect.succeed(false)),
    as("bucket"),
  );

export type Zone = { readonly id: string; readonly name: string };

export const zoneOf = (accountId: string, zone: string) =>
  listZones.items({ name: zone, account: { id: accountId } }).pipe(
    Stream.filter((found) => found.name === zone),
    Stream.runCollect,
    Effect.map((all) => {
      const [found] = [...all];

      return found === undefined ? null : ({ id: found.id, name: found.name } satisfies Zone);
    }),
    as("zone"),
  );

const zoned = (accountId: string, name: string, zone: Zone) =>
  Effect.all(
    {
      routes: listRoutes.items({ zoneId: zone.id }).pipe(
        Stream.filter((route) => route.script === names(name).script),
        Stream.map((route) => ({ id: route.id, pattern: route.pattern })),
        Stream.runCollect,
        as("routes"),
      ),
      domains: listDomains.items({ accountId, service: names(name).script, zoneId: zone.id }).pipe(
        Stream.filter((domain) => domain.service === names(name).script),
        Stream.map((domain) => ({ id: domain.id, hostname: domain.hostname })),
        Stream.runCollect,
        as("routes"),
      ),
      wildcard: listRecords
        .items({ zoneId: zone.id, name: { exact: `*.${zone.name}` } })
        .pipe(Stream.runCollect, as("dns")),
    },
    { concurrency: "unbounded" },
  ).pipe(
    Effect.map(
      (found) =>
        ({
          routes: [...found.routes],
          domains: [...found.domains],
          records: [...found.wildcard].flatMap((record) =>
            record.comment === recordComment(name) ? [record.id] : [],
          ),
          wildcard: found.wildcard.length > 0,
        }) satisfies Zoned,
    ),
  );

export const seen = (accountId: string, name: string, zone: Zone | null) =>
  Effect.all(
    {
      zone: zone === null ? Effect.succeed(null) : zoned(accountId, name, zone),
      tag: script(accountId, names(name).script),
      namespaces: namespaces(accountId, names(name).script),
      bucket: bucketExists(accountId, names(name).bucket),
      apps: apps(accountId),
    },
    { concurrency: "unbounded" },
  ).pipe(
    Effect.flatMap((found) =>
      containerApps(
        accountId,
        found.namespaces.map((namespace) => namespace.id ?? ""),
      ).pipe(
        Effect.map(
          (containers) =>
            ({
              script:
                found.tag === null
                  ? null
                  : {
                      tag: found.tag,
                      classes: found.namespaces.flatMap((namespace) => namespace.class ?? []),
                    },
              bucket: found.bucket,
              apps: found.apps,
              containers,
              zone: found.zone,
            }) satisfies Seen,
        ),
      ),
    ),
  );

export const ensureBucket = (accountId: string, name: string) =>
  bucketExists(accountId, names(name).bucket).pipe(
    Effect.flatMap((exists) =>
      exists
        ? Effect.void
        : createBucket({ accountId, name: names(name).bucket }).pipe(as("bucket")),
    ),
  );

export const ensurePreview = (accountId: string, name: string, zone: Zone, preview: Preview) =>
  Effect.gen(function* () {
    const before = yield* seen(accountId, name, zone);

    const { bypass, foreign } = owned(before, name);

    if (foreign.some((app) => app.name === names(name).preview)) {
      return yield* new AccessNotReady({
        message: `An Access app named ${names(name).preview} guards something other than raiden's previews.`,
      });
    }

    if (before.zone?.wildcard === false) {
      yield* createRecord({
        zoneId: zone.id,
        name: `*.${zone.name}`,
        type: "AAAA",
        content: "100::",
        proxied: true,
        ttl: 1,
        comment: recordComment(name),
      }).pipe(as("dns"));
    }

    const app = {
      accountId,
      type: "self_hosted",
      name: names(name).preview,
      domain: previewHosts(preview),
      destinations: [{ type: "public", uri: previewHosts(preview) }],
      sessionDuration: "24h",
      policies: [{ decision: "bypass", include: [{ everyone: {} }] }],
    };

    const [current] = bypass;

    yield* (
      current === undefined
        ? createAccessApplicationForAccount(app)
        : updateAccessApplicationForAccount({ ...app, appId: current.id })
    ).pipe(as("access"));
  });

export const previewSecret = () =>
  Array.from(crypto.getRandomValues(new Uint8Array(32)), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");

export const ensureAccess = (accountId: string, name: string, email: string) =>
  Effect.gen(function* () {
    const before = yield* seen(accountId, name, null);

    if (before.script === null) {
      return yield* new AccessNotReady({ message: `Worker ${name} is not deployed yet.` });
    }

    const { ours, foreign } = owned(before, name);

    if (ours.length === 0 && foreign.length > 0) {
      return yield* new AccessNotReady({
        message: `An Access app named ${name} guards something other than this Worker.`,
      });
    }

    const app = {
      accountId,
      type: "self_hosted",
      name: names(name).access,
      sessionDuration: "720h",
      destinations: [
        { type: "worker", workerId: before.script.tag },
        { type: "preview_worker", workerId: before.script.tag },
      ],
      policies: [{ decision: "allow", include: [{ email: { email } }] }],
    };

    const [current] = ours;

    yield* (
      current === undefined
        ? createAccessApplicationForAccount(app)
        : updateAccessApplicationForAccount({ ...app, appId: current.id })
    ).pipe(as("access"));

    const aud = owned(yield* seen(accountId, name, null), name).ours[0]?.aud;

    if (aud === undefined || aud === null) {
      return yield* new AccessNotReady({ message: `Access app ${name} has no audience tag.` });
    }

    return aud;
  });

export const teamDomain = (url: string, aud: string) =>
  Effect.tryPromise({
    try: async () => fetch(`${url}/api/health`, { redirect: "manual" }),
    catch: () => new AccessNotReady({ message: `${url} does not answer yet.` }),
  }).pipe(
    Effect.flatMap((response) =>
      Option.match(
        Option.filter(accessLogin(response.headers.get("location")), (login) => login.kid === aud),
        {
          onNone: () =>
            Effect.fail(
              new AccessNotReady({ message: `Access is not answering in front of ${url} yet.` }),
            ),
          onSome: (login) => Effect.succeed(login.host),
        },
      ),
    ),
    Effect.retry({ schedule: Schedule.spaced("2 seconds"), times: 60 }),
  );

export const putSecrets = (
  accountId: string,
  name: string,
  secrets: ReadonlyArray<readonly [string, string]>,
) =>
  Effect.forEach(secrets, ([secret, text]) =>
    putScriptSecret({
      accountId,
      scriptName: names(name).script,
      name: secret,
      text,
      type: "secret_text",
    }),
  ).pipe(as("worker"));

const retry = { schedule: Schedule.spaced("3 seconds"), times: 40 } as const;

const tell = (progress: (text: string) => void, text: string) => Effect.sync(() => progress(text));

export type Mine = {
  readonly apps: ReadonlyArray<App>;
  readonly containers: ReadonlyArray<string>;
  readonly zone: (Zoned & { readonly zone: Zone }) | null;
};

export const remove = (
  accountId: string,
  name: string,
  owned: Mine,
  progress: (text: string) => void,
) =>
  Effect.gen(function* () {
    const zoneId = owned.zone?.zone.id ?? "";

    for (const route of owned.zone?.routes ?? []) {
      yield* tell(progress, `Removing the route ${route.pattern}`);
      yield* deleteRoute({ zoneId, routeId: route.id }).pipe(as("routes"));
    }

    for (const domain of owned.zone?.domains ?? []) {
      yield* tell(progress, `Removing the custom domain ${domain.hostname}`);
      yield* deleteDomain({ accountId, domainId: domain.id }).pipe(as("routes"));
    }

    for (const record of owned.zone?.records ?? []) {
      yield* tell(progress, `Removing the DNS record raiden made for preview hosts`);
      yield* deleteRecord({ zoneId, dnsRecordId: record }).pipe(as("dns"));
    }

    for (const container of owned.containers) {
      yield* tell(progress, `Removing the container application ${container}`);
      yield* containersApi(accountId, `applications/${container}`, "DELETE").pipe(as("containers"));
    }

    for (const app of owned.apps) {
      yield* tell(progress, `Removing the Access app ${app.name}`);
      yield* deleteAccessApplicationForAccount({ accountId, appId: app.id }).pipe(as("access"));
    }

    yield* tell(progress, `Removing the Worker ${names(name).script}`);
    yield* deleteScript({ accountId, scriptName: names(name).script, force: true }).pipe(
      Effect.catchTag("WorkerNotFound", () => Effect.void),
      as("worker"),
    );

    yield* tell(progress, `Removing the bucket ${names(name).bucket}`);

    const bucketName = names(name).bucket;

    const empty = Effect.gen(function* () {
      const objects = yield* listObjects
        .items({ accountId, bucketName, perPage: 1000 })
        .pipe(Stream.runCollect);

      const keys = [...objects].flatMap((object) => (object.key ? [object.key] : []));

      for (let start = 0; start < keys.length; start += 1000) {
        yield* deleteObjects({ accountId, bucketName, body: keys.slice(start, start + 1000) });
      }

      yield* deleteBucket({ accountId, bucketName });
    });

    yield* empty.pipe(
      Effect.retry({ while: (error) => Predicate.isTagged(error, "BucketNotEmpty"), ...retry }),
      Effect.catchTag("NoSuchBucket", () => Effect.void),
      as("bucket"),
    );
  });

const containersLeft = (accountId: string, ids: ReadonlyArray<string>) =>
  Effect.forEach(ids, (id) =>
    containersApi(accountId, `applications/${id}`, "GET").pipe(
      Effect.as([`container application ${id}`]),
      Effect.catch(() => Effect.succeed([])),
    ),
  ).pipe(Effect.map((all) => all.flat()));

export const leftovers = (accountId: string, name: string, owned: Mine) =>
  Effect.all([
    seen(accountId, name, owned.zone?.zone ?? null),
    containersLeft(accountId, owned.containers),
  ]).pipe(
    Effect.map(([left, containers]) => [
      ...containers,
      ...(left.zone?.routes ?? []).map((route) => `route ${route.pattern}`),
      ...(left.zone?.domains ?? []).map((domain) => `custom domain ${domain.hostname}`),
      ...(left.zone?.records ?? []).map(() => `DNS record ${recordComment(name)}`),
      ...(left.script === null ? [] : [`Worker ${names(name).script}`]),
      ...(left.bucket ? [`R2 bucket ${names(name).bucket}`] : []),
      ...left.apps
        .filter((app) => owned.apps.some((guard) => guard.id === app.id))
        .map((app) => `Access app ${app.name}`),
    ]),
  );
