import { Option, Schema } from "effect";

const propertiesOf = Schema.decodeUnknownSync(
  Schema.Record(Schema.String, Schema.Record(Schema.String, Schema.Unknown)),
);

export const toolParameters = <S extends Schema.Constraint>(
  input: S,
  descriptions: Partial<Record<keyof S["Type"], string>>,
) => {
  const { schema, definitions } = Schema.toJsonSchemaDocument(input, {
    onExcessProperty: "error",
    includeAnnotationKey: (key) => key === "enum",
  });

  const properties = propertiesOf(schema.properties);
  const labels = new Map(Object.entries(descriptions));

  const complete =
    Object.keys(definitions).length === 0 ? schema : { ...schema, $defs: definitions };

  return {
    ...complete,
    properties: Object.fromEntries(
      Object.entries(properties).map(([key, spec]) => [
        key,
        labels.has(key) ? { ...spec, description: labels.get(key) } : spec,
      ]),
    ),
  };
};

export const textOutput = (text: string) => [{ type: "text" as const, text }];

export const say = (text: string, isError = false) => ({ output: textOutput(text), isError });

export const fail = (text: string) => say(text, true);

export const checkedTool = <S extends Schema.ConstraintDecoder<unknown>>(
  input: S,
  descriptions: Partial<Record<keyof S["Type"], string>>,
  invalid: string,
) => {
  const parameters = toolParameters(input, descriptions);
  const parse = Schema.decodeUnknownOption(input);

  return (run: (args: S["Type"]) => Promise<ReturnType<typeof say>>) => ({
    parameters,
    execute: async (args: Parameters<typeof parse>[0]) => {
      const parsed = parse(args);

      return Option.isNone(parsed) ? fail(invalid) : run(parsed.value);
    },
  });
};
