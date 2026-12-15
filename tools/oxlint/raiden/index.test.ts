import cloudflare from "@cloudflare/oxlint-config";
import { RuleTester } from "oxlint/plugins-dev";
import { describe, expect, it } from "vitest";
import oxlintConfig from "../../../oxlint.config.ts";
import plugin from "./index.ts";

RuleTester.describe = describe;

RuleTester.it = it;

const tester = new RuleTester({ languageOptions: { parserOptions: { lang: "ts" } } });
const { rules } = plugin;
const testedRules: Array<string> = [];

const runRule = (name: keyof typeof rules, cases: Parameters<RuleTester["run"]>[2]) => {
  testedRules.push(name);
  tester.run(name, rules[name], cases);
};

runRule("no-comments", {
  valid: [
    "#!/usr/bin/env node\nexport const x = 1;",
    "// SPDX-License-Identifier: MIT\nexport const x = 1;",
    "// prettier-ignore\nconst a = [1, 2];",
    "// oxfmt-ignore\nconst a = [1, 2];",
    "import(/* @vite-ignore */ path);",
    "/*#__PURE__*/ make();",
    '/// <reference types="node" />\nexport const x = 1;',
    "// https://github.com/Yeshwanthyk/raiden/issues/42\nexport const x = 1;",
  ],
  invalid: [
    { code: "// narrating what the next line does\nconst x = 1;", errors: 1 },
    { code: "/* ---------- Section banner ---------- */\nconst x = 1;", errors: 1 },
    { code: "/** JSDoc narration */\nexport const x = 1;", errors: 1 },
    { code: "// IMPORTANT: do not remove this\nconst x = 1;", errors: 1 },
    { code: "// eslint-disable-next-line no-console\nconsole.log(1);", errors: 1 },
    { code: "// oxlint-disable-next-line raiden/no-type-assertion\nconst x = 1;", errors: 1 },
    { code: "// @ts-ignore\nconst x: number = 1;", errors: 1 },
    { code: "// @ts-expect-error\nconst x: number = 1;", errors: 1 },
    { code: "// @ts-nocheck\nconst x = 1;", errors: 1 },
    { code: "/* v8 ignore next */\nconst x = 1;", errors: 1 },
  ],
});

runRule("no-effect-run", {
  valid: ["export const program = Effect.succeed(1).pipe(Effect.map((n) => n + 1));"],
  invalid: [
    { code: "Effect.runPromise(program);", errors: 1 },
    { code: "Effect['runPromise'](program);", errors: 1 },
    { code: "Effect.runSync(program);", errors: 1 },
    { code: "Effect.runFork(program);", errors: 1 },
    { code: "pipe(program, Effect.runPromise);", errors: 1 },
  ],
});

runRule("no-json-parse", {
  valid: [
    "JSON[method](text);",
    "const decode = Schema.decodeUnknownSync(Schema.fromJsonString(Body));",
  ],
  invalid: [
    { code: "JSON['parse'](text);", errors: 1 },
    { code: "const body: unknown = JSON.parse(text);", errors: 1 },
  ],
});

runRule("no-type-assertion", {
  valid: ["const kinds = ['a', 'b'] as const;", "const n: number = 1;"],
  invalid: [
    { code: "const body = value as Body;", errors: 1 },
    { code: "const body = <Body>value;", errors: 1 },
    { code: "const body = value as unknown as Body;", errors: 2 },
  ],
});

runRule("no-throw-in-generator", {
  valid: [
    "Effect.gen(function* () { return yield* new Missing(); });",
    "function check(ok: boolean) { if (!ok) throw new Error('bad'); }",
    "Effect.gen(function* () { yield* Effect.sync(() => { throw new Error('defect'); }); });",
  ],
  invalid: [
    { code: "Effect.gen(function* () { throw new Error('bad'); });", errors: 1 },
    { code: "function* steps() { if (done) throw new Error('bad'); }", errors: 1 },
    { code: "const f = Effect.fn(function* () { throw new Error('bad'); });", errors: 1 },
  ],
});

runRule("no-proxy-token", {
  valid: [
    "const login = await home.repo(id);",
    "const { repo } = await home.tokenless(id);",
    "const tokenForProxy = 1;",
    "const tools = await home.mcpTools();",
  ],
  invalid: [
    { code: "const login = await home.tokenForProxy(id);", errors: 1 },
    { code: "const login = await env.Home.getByName(OWNER).tokenForProxy(id);", errors: 1 },
    { code: "const login = await home['tokenForProxy'](id);", errors: 1 },
    { code: "const { ['tokenForProxy']: read } = home;", errors: 1 },
    { code: "const { tokenForProxy } = home;", errors: 1 },
    { code: "const login = await home.mcpForProxy(server, tool);", errors: 1 },
    { code: "const login = await home['mcpForProxy'](server, tool);", errors: 1 },
    { code: "const { mcpForProxy } = env.Home.getByName(OWNER);", errors: 1 },
  ],
});

runRule("pure-fold", {
  valid: [
    "const due = event.at + 30_000;",
    "const when = new Date(event.at).toISOString();",
    "const n = Math.max(a, b);",
    "const { at } = event;",
    "Date['parse'](text);",
    "const { ['max']: maximum } = Math;",
    "const { max } = Math;",
  ],
  invalid: [
    { code: "Date['now']();", errors: 1 },
    { code: "const { ['now']: now } = Date;", errors: 1 },
    { code: "window['fetch'](url);", errors: 1 },
    { code: "const now = Date.now();", errors: 1 },
    { code: "const now = new Date();", errors: 1 },
    { code: "const id = Math.random();", errors: 1 },
    { code: "const id = crypto.randomUUID();", errors: 1 },
    { code: "const t = performance.now();", errors: 1 },
    { code: "console.log(state);", errors: 1 },
    { code: "fetch('https://example.com');", errors: 1 },
    { code: "setTimeout(tick, 10);", errors: 1 },
    { code: "const now = globalThis.Date.now();", errors: 1 },
    { code: "const id = self.crypto.randomUUID();", errors: 1 },
    { code: "const { now } = Date;", errors: 1 },
    { code: "const { random } = globalThis.Math;", errors: 1 },
    { code: "const { ...all } = Date;", errors: 1 },
    { code: "globalThis.fetch('https://example.com');", errors: 1 },
    { code: "const now = new globalThis.Date();", errors: 1 },
  ],
});

runRule("explicit-exports", {
  valid: [
    "export { a } from './module';",
    {
      filename: "Widget.nitro.ts",
      code: "export * from '#nitro/Widget'; export declare class Widget {}",
    },
  ],
  invalid: [
    { code: "export * from './module';", errors: 1 },
    { code: "export type * from './module';", errors: 1 },
    { code: "export * from '#nitro/Widget';", errors: 1 },
    {
      filename: "Widget.nitro.ts",
      code: "export * from '#nitro/Other'; export declare class Widget {}",
      errors: 1,
    },
    {
      filename: "Widget.nitro.ts",
      code: "export * from '#nitro/Widget'; export declare class Other {}",
      errors: 1,
    },
    { code: "export { x } from './a'; export { y as x } from './b';", errors: 1 },
  ],
});

describe("raiden lint policy", () => {
  it("tests every exported raiden rule with failing fixtures", () => {
    expect([...testedRules].toSorted()).toEqual(Object.keys(rules).toSorted());
  });

  it("keeps oxlint overrides pinned to the approved list", () => {
    const custom = (oxlintConfig.overrides ?? []).slice((cloudflare.overrides ?? []).length);

    expect(custom).toEqual([
      { files: ["scripts/**"], rules: { "no-console": "off" } },
      { files: ["src/**/fold.ts"], rules: { "raiden/pure-fold": "error" } },
      { files: ["src/session/**"], rules: { "raiden/no-proxy-token": "error" } },
    ]);
  });
});
