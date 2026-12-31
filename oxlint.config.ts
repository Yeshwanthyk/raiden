import cloudflare from "@cloudflare/oxlint-config";
import { defineConfig } from "oxlint";
import { sharedBrowserModules } from "./tools/oxlint/raiden/imports.ts";

const testFiles = ["**/*.test.ts", "**/*.test.tsx", "**/*.setup.ts"];

export default defineConfig({
  ...cloudflare,
  options: { ...cloudflare.options, typeAware: true, typeCheck: true },
  ignorePatterns: [
    ...(cloudflare.ignorePatterns ?? []),
    "**/dist/**",
    "vendor/**",
    "work/**",
    "site/**",
    "tools/oxlint/anti-slop/**",
    ".agents/**",
    ".claude/**",
    ".pi/**",
  ],
  jsPlugins: [
    ...(cloudflare.jsPlugins ?? []),
    { name: "landmines-testing", specifier: "@interfere/landmines/testing" },
    { name: "landmines-style", specifier: "@interfere/landmines/style" },
    { name: "landmines-structure", specifier: "@interfere/landmines/structure" },
    { name: "landmines-types", specifier: "@interfere/landmines/types" },
    { name: "anti-slop", specifier: "./tools/oxlint/anti-slop/index.ts" },
    { name: "anti-slop-effect", specifier: "./tools/oxlint/anti-slop/effect/index.ts" },
    { name: "raiden", specifier: "./tools/oxlint/raiden/index.ts" },
  ],
  rules: {
    ...cloudflare.rules,
    "vitest/no-focused-tests": "error",
    "vitest/no-disabled-tests": "error",
    "vitest/no-identical-title": "error",

    "landmines-testing/no-fixed-sleep": "error",
    "landmines-testing/no-flake-masking": "error",
    "landmines-testing/no-test-doubles": "error",
    "landmines-testing/no-unsignaled-poll": "error",
    "landmines-testing/strict-msw": "error",
    "landmines-structure/colocated-tests": "error",
    "landmines-structure/package-exports": "error",
    "landmines-structure/test-file-names": "error",
    "landmines-types/no-explicit-return-types": "error",

    "oxc/no-accumulating-spread": "error",
    "anti-slop/no-array-filter-map": "error",
    "anti-slop/no-reduce-accumulator-copy": "error",
    "anti-slop/no-chained-type-assertions": "error",
    "anti-slop/no-conditional-empty-object-spread": "error",
    "anti-slop/no-known-value-widening": "error",
    "anti-slop/no-module-mocking": "error",
    "anti-slop/no-object-parameters": "error",
    "anti-slop/no-reflect-apply": "error",
    "anti-slop/no-reflect-get": "error",
    "anti-slop/no-runtime-typeof": "error",
    "anti-slop/no-shape-in-symbol-names": "error",
    "anti-slop/no-unknown-parameters": "error",
    "anti-slop/no-unknown-returns": "error",
    "anti-slop/no-unknown-type-aliases": "error",
    "anti-slop/no-unsafe-dictionary-type": "error",
    "anti-slop/no-widen-then-assert": "error",
    "anti-slop/require-readable-spacing": "error",

    "anti-slop-effect/no-manual-effect-error-tag": "error",
    "anti-slop-effect/no-manual-tag-comparison": "error",
    "anti-slop-effect/no-manual-tagged-construction": "error",
    "anti-slop-effect/no-service-constructor-imports": "error",
    "anti-slop-effect/prefer-effect-match": "error",

    "no-restricted-imports": [
      "error",
      {
        paths: [
          { name: "@effect/platform", message: "Platform APIs come from effect and effect/*." },
          { name: "@effect/schema", message: "Schema comes from effect." },
        ],
        patterns: [
          {
            group: ["@effect/platform/*", "@effect/schema/*"],
            message: "Platform and Schema APIs come from effect and effect/*.",
          },
        ],
      },
    ],
    "raiden/no-async-transaction": "error",
    "raiden/no-comments": "error",
    "raiden/no-effect-run": "error",
    "raiden/no-json-parse": "error",
    "raiden/no-type-assertion": "error",
    "raiden/no-throw-in-generator": "error",
  },
  overrides: [
    ...(cloudflare.overrides ?? []),
    {
      files: ["scripts/**"],
      rules: { "no-console": "off" },
    },
    {
      files: ["src/**/fold.ts"],
      rules: { "raiden/pure-fold": "error" },
    },
    {
      files: ["src/**"],
      excludeFiles: testFiles,
      rules: { "raiden/no-proxy-token": "error" },
    },
    {
      files: ["src/session/**"],
      excludeFiles: testFiles,
      rules: { "raiden/session-proxy": "error" },
    },
    {
      files: ["src/session/**", "src/ui/**"],
      excludeFiles: testFiles,
      rules: { "raiden/no-direct-fetch": "error" },
    },
    {
      files: [
        "src/ui/**",
        "src/protocol/**",
        ...sharedBrowserModules.map((name) => `src/${name}.ts`),
      ],
      excludeFiles: testFiles,
      rules: { "raiden/browser-imports": "error" },
    },
  ],
});
