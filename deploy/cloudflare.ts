import { listAccounts } from "@distilled.cloud/cloudflare/accounts";
import { Credentials, formatHeaders, fromApiToken } from "@distilled.cloud/cloudflare/Credentials";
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
  deleteScript,
  getSubdomain,
  listScripts,
  putScriptSecret,
} from "@distilled.cloud/cloudflare/workers";
import {
  createAccessApplicationForAccount,
  deleteAccessApplicationForAccount,
  listAccessApplicationsForAccount,
  updateAccessApplicationForAccount,
} from "@distilled.cloud/cloudflare/zero-trust";
import { Data, Effect, Layer, Option, Predicate, Schedule, Schema, Stream } from "effect";
import type { Redacted } from "effect";
import { FetchHttpClient, HttpClient, HttpClientResponse } from "effect/http";
import { accessLogin, names, owned } from "./plan.ts";
import type { App, Seen } from "./plan.ts";

export const cloudflareLayer = (token: Redacted.Redacted<string>) =>
  Layer.merge(fromApiToken({ apiToken: token }), FetchHttpClient.layer);

export const PERMISSIONS = {
  accounts: "Account Settings: Read",
  worker: "Workers Scripts: Edit",
  bucket: "Workers R2 Storage: Edit",
  access: "Access: Apps and Policies: Edit",
  containers: "Containers: Edit",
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

export const seen = (accountId: string, name: string) =>
  Effect.all(
    {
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

export const ensureAccess = (accountId: string, name: string, email: string) =>
  Effect.gen(function* () {
    const before = yield* seen(accountId, name);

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

    const aud = owned(yield* seen(accountId, name), name).ours[0]?.aud;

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

export const remove = (
  accountId: string,
  name: string,
  owned: Pick<Seen, "apps" | "containers">,
  progress: (text: string) => void,
) =>
  Effect.gen(function* () {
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

export const leftovers = (
  accountId: string,
  name: string,
  owned: Pick<Seen, "apps" | "containers">,
) =>
  Effect.all([seen(accountId, name), containersLeft(accountId, owned.containers)]).pipe(
    Effect.map(([left, containers]) => [
      ...containers,
      ...(left.script === null ? [] : [`Worker ${names(name).script}`]),
      ...(left.bucket ? [`R2 bucket ${names(name).bucket}`] : []),
      ...left.apps
        .filter((app) => owned.apps.some((guard) => guard.id === app.id))
        .map((app) => `Access app ${app.name}`),
    ]),
  );
