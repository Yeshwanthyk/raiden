import { describe, expect, it } from "@effect/vitest";
import { Option } from "effect";
import { deployConfig, plan, planLines, routeHost, builtOf } from "./plan.ts";

const target = {
  name: "raiden-try",
  account: "0123456789abcdef0123456789abcdef",
  url: "https://raiden-try.someone.workers.dev",
  email: "owner@example.com",
  containers: 0,
};

const nothing = { script: false, bucket: false, access: false };

describe("init plan", () => {
  it("lists exactly what a fresh account gets, in the order init makes it", () => {
    expect(planLines(plan(target, nothing))).toStrictEqual([
      "create bucket     raiden-try-files  R2 bucket for session files",
      "create worker     raiden-try  https://raiden-try.someone.workers.dev",
      "create access     raiden-try  Access app that admits only owner@example.com",
      "set    secrets    ACCESS_TEAM_DOMAIN, ACCESS_AUD, ACCESS_EMAILS  Worker secrets on raiden-try",
      "skip   containers -  none in this build",
    ]);
  });

  it("updates what is already there instead of creating it twice", () => {
    const steps = plan(target, { script: true, bucket: true, access: true });

    expect(steps.map((step) => step.action)).toStrictEqual([
      "keep",
      "update",
      "update",
      "set",
      "skip",
    ]);
  });

  it("names a container step without deploying it separately", () => {
    expect(plan({ ...target, containers: 2 }, nothing).at(-1)?.detail).toBe(
      "2 in this build; deployed by wrangler",
    );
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
