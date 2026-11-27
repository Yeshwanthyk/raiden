import { describe, expect, it } from "@effect/vitest";
import { Option } from "effect";
import {
  accessLogin,
  builtOf,
  builtPreview,
  bypassZone,
  deployConfig,
  imagesIn,
  owned,
  plan,
  planLines,
  previewOf,
  refusal,
  routeHost,
} from "./plan.ts";
import type { Seen } from "./plan.ts";

const target = {
  name: "raiden-try",
  url: "https://raiden-try.someone.workers.dev",
  email: "owner@example.com",
  images: null,
  preview: null,
};

const sandbox = `registry.cloudflare.com/raiden/sandbox@sha256:${"ab".repeat(32)}`;

const claude = `registry.cloudflare.com/raiden/claude@sha256:${"cd".repeat(32)}`;

const images = imagesIn(`${claude} ${sandbox}`);

const nothing: Seen = { script: null, bucket: false, apps: [], containers: [], zone: null };

const raiden = { tag: "tag-raiden", classes: ["Home", "Session"] };

const app = (workers: ReadonlyArray<string>) => ({
  id: "app-1",
  name: "raiden-try",
  aud: "aud-1",
  workers,
  domain: null,
});

const mine: Seen = {
  script: raiden,
  bucket: true,
  apps: [app(["tag-raiden"])],
  containers: ["container-1"],
  zone: null,
};

const trusted = { configured: true, force: false };

describe("init plan", () => {
  it("lists exactly what a fresh account gets, in the order init makes it", () => {
    expect(planLines(plan(target, nothing))).toStrictEqual([
      "create bucket  raiden-try-files  R2 bucket for session files",
      "create worker  raiden-try  https://raiden-try.someone.workers.dev",
      'skip   sandbox off  no sessions: the token lacks "Containers: Edit", or the account has no Containers',
      "skip   claude  off  no container: Claude subscription models need one",
      "create access  raiden-try  Access app that admits only owner@example.com",
      "skip   preview off  workers.dev only: previews need a zone (raiden init --zone <your zone>)",
      "set    secrets ACCESS_TEAM_DOMAIN, ACCESS_AUD, ACCESS_EMAILS  Worker secrets on raiden-try",
    ]);
  });

  it("updates what is already there instead of creating it twice", () => {
    expect(plan({ ...target, images }, mine).map((step) => step.action)).toStrictEqual([
      "keep",
      "update",
      "update",
      "create",
      "update",
      "skip",
      "set",
    ]);
    expect(plan({ ...target, images }, nothing).slice(2, 4)).toMatchObject([
      { what: "sandbox", name: "Session, Box, Egress", action: "create" },
      {
        what: "claude",
        name: "Claude",
        action: "create",
        detail: "container image sha256:cdcdcdc…",
      },
    ]);
    expect(
      plan(
        { ...target, images },
        { ...mine, script: { ...raiden, classes: [...raiden.classes, "Claude"] } },
      )[3],
    ).toMatchObject({ what: "claude", action: "update" });
  });

  it("points the built Worker at its own name, bucket and workers.dev only", () => {
    const built = {
      name: "raiden",
      main: "index.js",
      routes: [{ pattern: "raiden-dev.example.dev", custom_domain: true }],
      r2_buckets: [{ binding: "FILES", bucket_name: "raiden-files" }],
    };

    expect(deployConfig(built, "raiden-try", null, null)).toMatchObject({
      name: "raiden-try",
      topLevelName: "raiden-try",
      main: "index.js",
      workers_dev: true,
      routes: [],
      r2_buckets: [{ binding: "FILES", bucket_name: "raiden-try-files" }],
      containers: [],
    });
  });

  it("gives Session, Box and Egress the sandbox container and Claude its own, only when there are images", () => {
    expect(deployConfig({ name: "raiden" }, "raiden-try", images, null).containers).toStrictEqual([
      ...["Session", "Box", "Egress"].map((class_name) => ({
        class_name,
        scheduling_policy: "durable_object",
        images: { app: { image: sandbox } },
      })),
      {
        class_name: "Claude",
        scheduling_policy: "durable_object",
        images: { app: { image: claude } },
      },
    ]);
  });

  it("reads both pinned images out of a config, or none", () => {
    expect(images).toStrictEqual([
      { what: "sandbox", classes: ["Session", "Box", "Egress"], image: sandbox },
      { what: "claude", classes: ["Claude"], image: claude },
    ]);
    expect(imagesIn(sandbox)).toBeNull();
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

describe("preview hosts", () => {
  const preview = previewOf("raiden-try", "example.dev");

  const zoned = { ...target, url: "https://raiden-try.example.dev", preview };

  const empty = { routes: [], domains: [], records: [], wildcard: false };

  const bypass = {
    id: "app-2",
    name: "raiden-try-preview",
    aud: "aud-2",
    workers: [],
    domain: "*-raiden-try-preview.example.dev",
  };

  it("opens a route, a wildcard record and a bypass app on a fresh zone", () => {
    expect(planLines(plan(zoned, { ...nothing, zone: empty })).slice(5)).toStrictEqual([
      "create route   *-raiden-try-preview.example.dev/*  zone route for preview hosts",
      "create dns     *.example.dev  proxied wildcard record so preview hosts resolve",
      "create access  raiden-try-preview  Access bypass for *-raiden-try-preview.example.dev; raiden's signed links gate previews",
      "set    secrets ACCESS_TEAM_DOMAIN, ACCESS_AUD, ACCESS_EMAILS, PREVIEW_SECRET  Worker secrets on raiden-try",
    ]);
  });

  it("leaves a wildcard record it did not make alone", () => {
    expect(plan(zoned, { ...nothing, zone: { ...empty, wildcard: true } })[6]).toMatchObject({
      what: "dns",
      action: "keep",
      detail: "the zone's own wildcard record answers preview hosts; raiden leaves it alone",
    });
  });

  it("keeps what an earlier init made", () => {
    const again: Seen = {
      ...mine,
      apps: [app(["tag-raiden"]), bypass],
      zone: {
        routes: [{ id: "route-1", pattern: "*-raiden-try-preview.example.dev/*" }],
        domains: [{ id: "domain-1", hostname: "raiden-try.example.dev" }],
        records: ["record-1"],
        wildcard: true,
      },
    };

    expect(
      plan(zoned, again)
        .slice(5)
        .map((step) => step.action),
    ).toStrictEqual(["keep", "keep", "update", "set"]);
    expect(owned(again, "raiden-try")).toMatchObject({ bypass: [bypass], foreign: [] });
  });

  it("takes over the single preview host an earlier raiden made", () => {
    const single = { ...bypass, domain: "raiden-try-preview.example.dev" };

    expect(owned({ ...nothing, apps: [single] }, "raiden-try")).toMatchObject({
      bypass: [single],
      foreign: [],
    });
    expect(bypassZone("raiden-try", single)).toBe("example.dev");
  });

  it("refuses a same-named bypass app that opens other hosts", () => {
    const other: Seen = { ...nothing, apps: [{ ...bypass, domain: "*.example.dev" }] };

    expect(owned(other, "raiden-try")).toMatchObject({ bypass: [] });
    expect(
      Option.map(refusal("init", "raiden-try", other, trusted), (refused) => refused.message),
    ).toStrictEqual(
      Option.some(
        "An Access app named raiden-try-preview already guards something other than raiden raiden-try",
      ),
    );
  });

  it("moves the app onto the zone and routes preview hosts to it", () => {
    expect(
      deployConfig({ name: "raiden", vars: { MODE: "x" } }, "raiden-try", null, preview),
    ).toMatchObject({
      workers_dev: false,
      routes: [
        { pattern: "raiden-try.example.dev", custom_domain: true },
        { pattern: "raiden-try.example.dev/*", zone_name: "example.dev" },
        { pattern: "*-raiden-try-preview.example.dev/*", zone_name: "example.dev" },
      ],
      vars: { MODE: "x", PREVIEW_SUFFIX: "-raiden-try-preview.example.dev" },
    });
  });

  it("reads an environment's preview suffix and zone", () => {
    const decoded = builtOf({
      name: "raiden-dev",
      routes: [
        { pattern: "raiden-dev.example.dev", custom_domain: true },
        { pattern: "*-raiden-dev-preview.example.dev/*", zone_name: "example.dev" },
      ],
      vars: { PREVIEW_SUFFIX: "-raiden-dev-preview.example.dev" },
    });

    expect(Option.map(decoded, builtPreview)).toStrictEqual(
      Option.some({ zone: "example.dev", suffix: "-raiden-dev-preview.example.dev" }),
    );
    expect(builtPreview({ name: "raiden" })).toBeNull();
  });
});

describe("ownership", () => {
  const elsewhere: Seen = {
    script: raiden,
    bucket: true,
    apps: [app(["tag-other"])],
    containers: [],
    zone: null,
  };

  it("matches the Access app by the Worker it guards, not by its name", () => {
    expect(owned(elsewhere, "raiden-try")).toMatchObject({ ours: [], raiden: true });
    expect(owned(elsewhere, "raiden-try").foreign).toHaveLength(1);
    expect(plan(target, elsewhere)[4]?.action).toBe("create");
  });

  it("refuses init over a same-named Access app that guards something else", () => {
    expect(Option.isSome(refusal("init", "raiden-try", elsewhere, trusted))).toBe(true);
    expect(refusal("init", "raiden-try", mine, trusted)).toStrictEqual(Option.none());
  });

  it("asks before init deploys over a Worker that is not raiden", () => {
    const foreign: Seen = {
      script: { tag: "tag-raiden", classes: [] },
      bucket: false,
      apps: [],
      containers: [],
      zone: null,
    };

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
      containers: [],
      zone: null,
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
