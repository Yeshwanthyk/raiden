import { isBuiltin } from "node:module";
import { dirname, relative, resolve, sep } from "node:path";
import type { Expression, SourceCode, Visitor } from "./ast.ts";
import { binding, origin, rule, staticValue } from "./ast.ts";

export const sharedBrowserModules = [
  "files/media",
  "session/state",
  "session/root",
  "providers/contract",
  "providers/models",
  "providers/claude/prompt",
  "runner/contract",
];

export const moduleLoads = (
  source: SourceCode,
  visit: (node: Expression, spec: string) => void,
) => {
  const check = (node: Expression) => {
    const spec = staticValue(origin(source, node));

    if (spec) {
      visit(node, spec.split(/[?#]/u)[0] ?? "");
    }
  };

  return {
    ImportDeclaration(node) {
      if (node.importKind !== "type") {
        check(node.source);
      }
    },
    ExportNamedDeclaration(node) {
      if (node.source && node.exportKind !== "type") {
        check(node.source);
      }
    },
    ExportAllDeclaration(node) {
      if (node.exportKind !== "type") {
        check(node.source);
      }
    },
    ImportExpression(node) {
      check(node.source);
    },
    CallExpression(node) {
      const [arg] = node.arguments;

      if (
        node.callee.type === "Identifier" &&
        node.callee.name === "require" &&
        !binding(source, node.callee) &&
        arg &&
        arg.type !== "SpreadElement"
      ) {
        check(arg);
      }
    },
  } satisfies Visitor;
};

export const localModule = (filename: string, path: string) => {
  if (!path.startsWith(".") && !path.startsWith("/")) {
    return undefined;
  }

  const file = resolve(filename).split(sep).join("/");
  const root = file.slice(0, file.lastIndexOf("/src/") + 5);

  const absolute = path.startsWith("/")
    ? resolve(root, "..", path.slice(1))
    : resolve(dirname(file), path);

  return relative(root, absolute)
    .split(sep)
    .join("/")
    .replace(/\.[cm]?[jt]sx?$/u, "");
};

export const browserImports = rule(
  "Keep Worker code out of the browser module graph",
  (context) => {
    return moduleLoads(context.sourceCode, (node, spec) => {
      const target = localModule(context.filename, spec);

      if (target !== undefined) {
        if (
          target.startsWith("../vendor/") ||
          target.startsWith("protocol/") ||
          target.startsWith("ui/") ||
          sharedBrowserModules.includes(target)
        ) {
          return;
        }
      } else if (!isBuiltin(spec) && !spec.startsWith("cloudflare:")) {
        return;
      }

      context.report({
        node,
        message: `Browser code cannot load ${spec}. Use a protocol contract or a type-only import.`,
      });
    });
  },
);
