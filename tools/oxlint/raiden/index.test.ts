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
  valid: [
    "export const program = Effect.succeed(1).pipe(Effect.map((n) => n + 1));",
    "import { Effect as E } from 'effect'; E.map(program, f);",
    "import { Effect } from 'other'; Effect.runPromise(program);",
    "function start(Effect) { return Effect.runSync(program); }",
    "import { runSync } from 'other'; runSync(program);",
  ],
  invalid: [
    { code: "import { Effect as E } from 'effect'; E.runSync(program);", errors: 1 },
    { code: "import * as E from 'effect/Effect'; E.runFork(program);", errors: 1 },
    { code: "import * as E from 'effect'; E.Effect.runPromise(p);", errors: 1 },
    { code: "import { runSync as start } from 'effect/Effect'; start(program);", errors: 1 },
    { code: "const { runPromise: start } = Effect;", errors: 1 },
    { code: "const E = Effect; E[`runSync`](program);", errors: 1 },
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
    "const a = b; const b = a; JSON[a](text);",
    "const key = 'parse'; function read(key) { return JSON[key](text); }",
    "const JSON = parser; JSON.parse(text);",
    "function parse(JSON) { return JSON.parse(text); }",
    "const { stringify } = JSON;",
    "const decode = Schema.decodeUnknownSync(Schema.fromJsonString(Body));",
  ],
  invalid: [
    { code: "JSON['parse'](text);", errors: 1 },
    { code: "const key = 'parse' as const; JSON[key](text);", errors: 1 },
    { code: "const { parse: read } = globalThis.JSON;", errors: 1 },
    { code: "const json = JSON; json.parse(text);", errors: 1 },
    { code: "self.JSON[`parse`](text);", errors: 1 },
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
    { filename: "src/github/pull.ts", code: "import './proxy.ts';" },
    { filename: "src/mcp/client.ts", code: "import 'some-package/mcp/proxy';" },
    "import type { McpProxy } from '../mcp/proxy.ts';",
    { filename: "src/worker.ts", code: "import { ownerCall } from './mcp/proxy.ts';" },
    { filename: "src/github/proxy.ts", code: "home.tokenForProxy(id);" },
    { filename: "src/mcp/proxy.ts", code: "home.callMcp(s,t,args,id);" },
    "const { repo } = await home.tokenless(id);",
    "const tokenForProxy = 1;",
    "const tools = await home.mcpTools();",
  ],
  invalid: [
    { filename: "src/mcp/proxy.ts", code: "home.tokenForProxy(id);", errors: 1 },
    { filename: "src/github/proxy.ts", code: "home.callMcp(s,t,args);", errors: 1 },
    { filename: "src/mcp/client.ts", code: "import { ownerCall } from './proxy.ts';", errors: 1 },
    { filename: "src/mcp/client.ts", code: "export * from './helpers/../proxy.ts';", errors: 1 },
    {
      filename: "src/session/object.ts",
      code: "import { ownerCall as bypass } from '../mcp/proxy.ts';",
      errors: 1,
    },
    { filename: "src/session/object.ts", code: "export * from '../mcp/proxy.ts';", errors: 1 },
    { filename: "src/session/object.ts", code: "import('../mcp/proxy.ts');", errors: 1 },
    { code: "const { callMcp: bypass } = home;", errors: 1 },
    { code: "const key = 'tokenForProxy'; home[key](id);", errors: 1 },
    { code: "const key = 'callMcp'; const { [key]: send } = home;", errors: 1 },
    { code: "home?.[`callMcp`](s,t,args);", errors: 1 },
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
    "function tick(Date, fetch) { return fetch(Date.now()); }",
    "const Math = local; Math.random();",
    "const D = Date; new D(event.at);",
    "const when = new Date(event.at).toISOString();",
    "const n = Math.max(a, b);",
    "const { at } = event;",
    "Date['parse'](text);",
    "const { ['max']: maximum } = Math;",
    "const { max } = Math;",
  ],
  invalid: [
    { code: "Date['now']();", errors: 1 },
    { code: "Date();", errors: 1 },
    { code: "const D = globalThis.Date; D.now();", errors: 1 },
    { code: "const random = Math; random.random();", errors: 1 },
    { code: "const later = setTimeout; later(work);", errors: 1 },
    { code: "const { setInterval: tick } = window;", errors: 1 },
    { code: "const D = Date; new D();", errors: 1 },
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

runRule("no-async-transaction", {
  valid: [
    "storage.transactionSync(() => sql.exec(query));",
    "storage.transactionSync(work);",
    "storage.transaction(async () => doWork());",
    "const work = async () => write(); function apply(work) { storage.transactionSync(work); }",
    "storage.transactionSync(() => { const f = async () => write(); return row; });",
  ],
  invalid: [
    { code: "storage.transactionSync(async () => write());", errors: 1 },
    { code: "storage['transactionSync'](async function() { await write(); });", errors: 1 },
    { code: "storage.transactionSync(function* () { yield work(); });", errors: 1 },
    { code: "const f = async () => write(); const g = f; db.transactionSync(g);", errors: 1 },
    { code: "async function work() {} db.transactionSync(work);", errors: 1 },
  ],
});

runRule("session-proxy", {
  valid: [
    "this.ctx.exports.GithubProxy({props:{session:this.ctx.id.name ?? ''}});",
    "env.McpProxy({props:{session}});",
    "home.mcpTools(session);",
    "const props = { session }; const options = { props }; env.McpProxy(options);",
    "home.watchSources(session, server);",
    "proxy.fetch(request);",
    "const props = {session} as const; env.GithubProxy({props} satisfies Options);",
  ],
  invalid: [
    { code: "const session = 'other'; env.McpProxy({props:{session}});", errors: 1 },
    { code: "home.mcpTools(void 0);", errors: 1 },
    { code: "env.GithubProxy();", errors: 1 },
    { code: "env['McpProxy']({props:{}});", errors: 1 },
    { code: "env.McpProxy({props:{session:'other'}});", errors: 1 },
    { code: "env.McpProxy({props:{session}, ...opts});", errors: 1 },
    { code: "home.mcpTools();", errors: 1 },
    { code: "home.watchSources(undefined,server);", errors: 1 },
  ],
});

runRule("no-direct-fetch", {
  valid: [
    "function request(fetch) { return fetch(url); }",
    "const fetch = proxy.fetch; fetch(url);",
    "const {fetch} = proxy; fetch(url);",
    "const obj = { fetch(req) { return req; } }; obj.fetch(req);",
    "type Fetcher = typeof fetch;",
    "type Options = { fetch: Fetcher };",
    "const local = (window) => window.fetch(url);",
  ],
  invalid: [
    { code: "fetch(url);", errors: 1 },
    { code: "const send = fetch; send(url);", errors: 1 },
    { code: "createClient({fetch});", errors: 1 },
    { code: "const send = window.fetch;", errors: 1 },
    { code: "globalThis['fetch'](url);", errors: 1 },
    { code: "const { fetch: send } = self;", errors: 1 },
    { code: "const win = window; win.fetch(url);", errors: 1 },
  ],
});

const ui = "src/ui/views/page.tsx";

runRule("browser-imports", {
  valid: [
    { filename: ui, code: "import { read } from '../../protocol/client.ts';" },
    { filename: ui, code: "import { Ui } from '../../session/state.ts';" },
    { filename: ui, code: "import type { Home } from '../../home/object.ts';" },
    { filename: ui, code: "export type { Session } from '../../session/object.ts';" },
    { filename: ui, code: "import('../diff.tsx');" },
    { filename: ui, code: "import React from 'react';" },
    { filename: ui, code: "import '../../../vendor/viz/viz.js?raw';" },
  ],
  invalid: [
    { filename: ui, code: "import { Home } from '../../home/object.ts';", errors: 1 },
    { filename: ui, code: "import '../../session/../session/log.ts';", errors: 1 },
    { filename: ui, code: "export { openVault } from '../../home/vault.ts';", errors: 1 },
    { filename: ui, code: "export * from '../../github/proxy.ts';", errors: 1 },
    { filename: ui, code: "import(`../../worker.ts`);", errors: 1 },
    { filename: ui, code: "const path = '../../home/object.ts'; import(path);", errors: 1 },
    { filename: ui, code: "require('node:fs');", errors: 1 },
    { filename: ui, code: "import 'cloudflare:workers';", errors: 1 },
    { filename: ui, code: "import '/src/worker.ts';", errors: 1 },
    { filename: ui, code: "import '../../../cli/main.ts';", errors: 1 },
    { filename: "src/protocol/home.ts", code: "import '../session/object.ts?raw';", errors: 1 },
    { filename: "src/session/state.ts", code: "import './object.ts';", errors: 1 },
  ],
});

describe("raiden lint policy", () => {
  it("tests every exported raiden rule with failing fixtures", () => {
    expect([...testedRules].toSorted()).toEqual(Object.keys(rules).toSorted());
  });

  it("enables every Raiden rule without weakening the baseline in overrides", () => {
    const custom = (oxlintConfig.overrides ?? []).slice((cloudflare.overrides ?? []).length);

    const enabled = new Set(
      Object.entries(oxlintConfig.rules ?? {}).flatMap(([name, level]) =>
        level === "error" ? [name] : [],
      ),
    );

    for (const override of custom) {
      for (const [name, level] of Object.entries(override.rules ?? {})) {
        if (level === "error") {
          enabled.add(name);
        } else {
          expect(override).toEqual({ files: ["scripts/**"], rules: { "no-console": "off" } });
        }
      }
    }

    for (const name of Object.keys(rules)) {
      expect(enabled).toContain(`raiden/${name}`);
    }
  });
});
