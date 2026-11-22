import { describe, expect, it } from "@effect/vitest";
import { Option } from "effect";
import {
  accessLogin,
  builtOf,
  deployConfig,
  owned,
  plan,
  planLines,
  refusal,
  routeHost,
} from "./plan.ts";
import type { Seen } from "./plan.ts";

const target = {
  name: "raiden-try",
  url: "https://raiden-try.someone.workers.dev",
  email: "owner@example.com",
};

const nothing: Seen = { script: null, bucket: false, apps: [] };

const raiden = { tag: "tag-raiden", classes: ["Home", "Session"] };

const app = (workers: ReadonlyArray<string>) => ({
  id: "app-1",
  name: "raiden-try",
  aud: "aud-1",
  workers,
});

const mine: Seen = { script: raiden, bucket: true, apps: [app(["tag-raiden"])] };

const trusted = { configured: true, force: false };

describe("init plan", () => {
  it("lists exactly what a fresh account gets, in the order init makes it", () => {
    expect(planLines(plan(target, nothing))).toStrictEqual([
      "create bucket  raiden-try-files  R2 bucket for session files",
      "create worker  raiden-try  https://raiden-try.someone.workers.dev",
      "create access  raiden-try  Access app that admits only owner@example.com",
      "set    secrets ACCESS_TEAM_DOMAIN, ACCESS_AUD, ACCESS_EMAILS  Worker secrets on raiden-try",
    ]);
  });

  it("updates what is already there instead of creating it twice", () => {
    expect(plan(target, mine).map((step) => step.action)).toStrictEqual([
      "keep",
      "update",
      "update",
      "set",
    ]);
  });

  it("points the built Worker at its own name, bucket and workers.dev only", () => {
    const built = {
      name: "raiden",
      main: "index.js",
      routes: [{ pattern: "raiden-dev.example.dev", custom_domain: true }],
      r2_buckets: [{ binding: "FILES", bucket_name: "raiden-files" }],
    };

    expect(deployConfig(built, "raiden-try")).toMatchObject({
      name: "raiden-try",
      topLevelName: "raiden-try",
      main: "index.js",
      workers_dev: true,
      routes: [],
      r2_buckets: [{ binding: "FILES", bucket_name: "raiden-try-files" }],
    });
  });

  it("reads an environment's custom domain for the maintainer path", () => {
    const decoded = builtOf({
      name: "raiden-dev",
      routes: [
        { pattern: "raiden-dev.example.dev", custom_domain: true },
        { pattern: "raiden-dev.example.dev/*" },
      ],
    });

    expect(Option.map(decoded, routeHost)).toStrictEqual(Option.some("raiden-dev.example.dev"));
    expect(routeHost({ name: "raiden" })).toBeNull();
  });
});

describe("ownership", () => {
  const elsewhere: Seen = { script: raiden, bucket: true, apps: [app(["tag-other"])] };

  it("matches the Access app by the Worker it guards, not by its name", () => {
    expect(owned(elsewhere, "raiden-try")).toMatchObject({ ours: [], raiden: true });
    expect(owned(elsewhere, "raiden-try").foreign).toHaveLength(1);
    expect(plan(target, elsewhere)[2]?.action).toBe("create");
  });

  it("refuses init over a same-named Access app that guards something else", () => {
    expect(Option.isSome(refusal("init", "raiden-try", elsewhere, trusted))).toBe(true);
    expect(refusal("init", "raiden-try", mine, trusted)).toStrictEqual(Option.none());
  });

  it("asks before init deploys over a Worker that is not raiden", () => {
    const foreign: Seen = { script: { tag: "tag-raiden", classes: [] }, bucket: false, apps: [] };

    expect(
      Option.map(refusal("init", "raiden-try", foreign, trusted), (refused) => refused.confirm),
    ).toStrictEqual(Option.some(true));
    expect(refusal("init", "raiden-try", foreign, { ...trusted, force: true })).toStrictEqual(
      Option.none(),
    );
  });

  it("refuses destroy of a raiden this machine did not set up, unless forced", () => {
    const untrusted = { configured: false, force: false };

    expect(Option.isSome(refusal("destroy", "raiden-try", mine, untrusted))).toBe(true);
    expect(refusal("destroy", "raiden-try", mine, { ...untrusted, force: true })).toStrictEqual(
      Option.none(),
    );
  });

  it("refuses destroy of a same-named Worker that is not raiden, and never counts its app", () => {
    const foreign: Seen = {
      script: { tag: "tag-other", classes: ["Counter"] },
      bucket: false,
      apps: [app(["tag-elsewhere"])],
    };

    expect(Option.isSome(refusal("destroy", "raiden-try", foreign, trusted))).toBe(true);
    expect(owned(foreign, "raiden-try").ours).toStrictEqual([]);
  });
});

describe("access login", () => {
  it("accepts only an absolute cloudflareaccess.com redirect", () => {
    expect(accessLogin(null)).toStrictEqual(Option.none());
    expect(accessLogin("/cdn-cgi/access/login")).toStrictEqual(Option.none());
    expect(accessLogin("https://example.com/login?kid=aud-1")).toStrictEqual(Option.none());
    expect(
      accessLogin("https://team.cloudflareaccess.com/cdn-cgi/access/login/x?kid=aud-1"),
    ).toStrictEqual(Option.some({ host: "team.cloudflareaccess.com", kid: "aud-1" }));
  });
});
