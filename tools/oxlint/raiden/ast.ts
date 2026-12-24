import type { RuleTester } from "oxlint/plugins-dev";

type Rule = Parameters<RuleTester["run"]>[1];

type Create = NonNullable<Rule["create"]>;

export type Visitor = ReturnType<Create>;

export type NodeOf<K extends string> = Parameters<NonNullable<Visitor[K]>>[0];

export type SourceCode = Parameters<Create>[0]["sourceCode"];

export type Expression = NodeOf<"MemberExpression">["object"];

export type Argument = NodeOf<"CallExpression">["arguments"][number];

export const rule: (description: string, create: Create) => Rule = (description, create) => ({
  meta: { type: "problem", docs: { description } },
  create,
});

export const binding = (source: SourceCode, id: NodeOf<"Identifier">) => {
  let scope: ReturnType<SourceCode["getScope"]> | null = source.getScope(id);

  while (scope) {
    const variable = scope.set.get(id.name);

    if (variable) {
      return variable.defs[0];
    }

    scope = scope.upper;
  }

  return undefined;
};

export const origin = (source: SourceCode, value: Expression) => {
  let node = value;
  const seen = new Set<Expression>();

  while (!seen.has(node)) {
    seen.add(node);

    if (
      node.type === "TSAsExpression" ||
      node.type === "TSSatisfiesExpression" ||
      node.type === "TSNonNullExpression"
    ) {
      node = node.expression;
      continue;
    }

    if (node.type !== "Identifier") {
      break;
    }

    const def = binding(source, node);

    if (
      def?.parent?.type !== "VariableDeclaration" ||
      def.parent.kind !== "const" ||
      def.node.type !== "VariableDeclarator" ||
      def.node.id.type !== "Identifier" ||
      !def.node.init
    ) {
      break;
    }

    node = def.node.init;
  }

  return node;
};

export const staticValue = (node: Expression) => {
  if (node.type === "TemplateLiteral" && node.expressions.length === 0) {
    return node.quasis[0]?.value.cooked ?? undefined;
  }

  return node.type === "Literal" ? String(node.value) : undefined;
};

export const staticKey = (source: SourceCode, node: NodeOf<"MemberExpression" | "Property">) => {
  const key = node.type === "MemberExpression" ? node.property : node.key;

  if (key.type === "PrivateIdentifier") {
    return undefined;
  }

  if (!node.computed && key.type === "Identifier") {
    return key.name;
  }

  return staticValue(origin(source, key));
};

export const globalObjects = new Set(["globalThis", "self", "window"]);

export const globalName = (source: SourceCode, value: Expression) => {
  const node = origin(source, value);

  if (node.type === "Identifier") {
    return binding(source, node) === undefined ? node.name : undefined;
  }

  if (node.type === "MemberExpression") {
    const object = origin(source, node.object);

    if (
      object.type === "Identifier" &&
      globalObjects.has(object.name) &&
      !binding(source, object)
    ) {
      return staticKey(source, node);
    }
  }

  return undefined;
};
