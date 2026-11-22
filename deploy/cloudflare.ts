import { listAccounts } from "@distilled.cloud/cloudflare/accounts";
import { fromApiToken } from "@distilled.cloud/cloudflare/Credentials";
import {
  createBucket,
  deleteBucket,
  deleteObjects,
  getBucket,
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
import { Data, Effect, Layer, Predicate, Schedule, Stream } from "effect";
import type { Redacted } from "effect";
import { FetchHttpClient } from "effect/http";
import { names } from "./plan.ts";
import type { Found } from "./plan.ts";

export const cloudflareLayer = (token: Redacted.Redacted<string>) =>
  Layer.merge(fromApiToken({ apiToken: token }), FetchHttpClient.layer);

export const PERMISSIONS = {
  accounts: "Account Settings: Read",
  worker: "Workers Scripts: Edit",
  bucket: "Workers R2 Storage: Edit",
  access: "Access: Apps and Policies: Edit",
} as const;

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
);

export const subdomain = (accountId: string) =>
  getSubdomain({ accountId }).pipe(
    Effect.map((found) => found.subdomain),
    Effect.catchTag("SubdomainNotFound", () => Effect.succeed(null)),
  );

const script = (accountId: string, name: string) =>
  listScripts.items({ accountId }).pipe(
    Stream.filter((candidate) => candidate.id === name),
    Stream.runCollect,
    Effect.map((all) => [...all][0]),
  );

const accessApps = (accountId: string, name: string) =>
  listAccessApplicationsForAccount.items({ accountId }).pipe(
    Stream.filter((app) => app.name === name),
    Stream.runCollect,
    Effect.map((all) => [...all]),
  );

const bucketExists = (accountId: string, bucketName: string) =>
  getBucket({ accountId, bucketName }).pipe(
    Effect.as(true),
    Effect.catchTag("NoSuchBucket", () => Effect.succeed(false)),
  );

export const found = (accountId: string, name: string) =>
  Effect.all({
    script: script(accountId, names(name).script).pipe(Effect.map((it) => it !== undefined)),
    bucket: bucketExists(accountId, names(name).bucket),
    access: accessApps(accountId, names(name).access).pipe(Effect.map((it) => it.length > 0)),
  }).pipe(Effect.map((all) => all satisfies Found));

export const ensureBucket = (accountId: string, name: string) =>
  bucketExists(accountId, names(name).bucket).pipe(
    Effect.flatMap((exists) =>
      exists ? Effect.void : createBucket({ accountId, name: names(name).bucket }),
    ),
  );

export class AccessNotReady extends Data.TaggedError("AccessNotReady")<{
  readonly message: string;
}> {}

export const ensureAccess = (accountId: string, name: string, email: string) =>
  Effect.gen(function* () {
    const workerId = (yield* script(accountId, names(name).script))?.tag;

    if (workerId === undefined || workerId === null) {
      return yield* new AccessNotReady({ message: `Worker ${name} is not deployed yet.` });
    }

    const existing = (yield* accessApps(accountId, names(name).access))[0]?.id;

    const app = {
      accountId,
      type: "self_hosted",
      name: names(name).access,
      sessionDuration: "720h",
      destinations: [
        { type: "worker", workerId },
        { type: "preview_worker", workerId },
      ],
      policies: [{ decision: "allow", include: [{ email: { email } }] }],
    };

    if (existing === undefined || existing === null) {
      yield* createAccessApplicationForAccount(app);
    } else {
      yield* updateAccessApplicationForAccount({ ...app, appId: existing });
    }

    const aud = (yield* accessApps(accountId, names(name).access))[0]?.aud;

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
    Effect.flatMap((response) => {
      const location = response.headers.get("location");

      const login = location === null ? undefined : new URL(location);

      return login?.host.endsWith(".cloudflareaccess.com") === true &&
        login.searchParams.get("kid") === aud
        ? Effect.succeed(login.host)
        : Effect.fail(
            new AccessNotReady({ message: `Access is not answering in front of ${url} yet.` }),
          );
    }),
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
  );

const retry = { schedule: Schedule.spaced("3 seconds"), times: 40 } as const;

const tell = (progress: (text: string) => void, text: string) => Effect.sync(() => progress(text));

export const remove = (accountId: string, name: string, progress: (text: string) => void) =>
  Effect.gen(function* () {
    yield* tell(progress, `Removing the Access app ${names(name).access}`);

    for (const app of yield* accessApps(accountId, names(name).access)) {
      if (app.id !== undefined && app.id !== null) {
        yield* deleteAccessApplicationForAccount({ accountId, appId: app.id });
      }
    }

    yield* tell(progress, `Removing the Worker ${names(name).script}`);
    yield* deleteScript({ accountId, scriptName: names(name).script, force: true }).pipe(
      Effect.catchTag("WorkerNotFound", () => Effect.void),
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
    );
  });

export const leftovers = (accountId: string, name: string) =>
  Effect.gen(function* () {
    const left = yield* found(accountId, name);

    return [
      ...(left.script ? [`Worker ${names(name).script}`] : []),
      ...(left.bucket ? [`R2 bucket ${names(name).bucket}`] : []),
      ...(left.access ? [`Access app ${names(name).access}`] : []),
    ];
  });
