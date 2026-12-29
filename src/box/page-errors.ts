import { Option, Schema } from "effect";

const KEY = "pageErrors";

const MAX_ERRORS = 5;

const SHOWN_FOR = 60 * 60_000;

const storedOf = Schema.decodeUnknownOption(
  Schema.Struct({
    version: Schema.String,
    errors: Schema.Array(Schema.Struct({ message: Schema.String, at: Schema.Number })),
  }),
);

export const openPageErrors = (kv: SyncKvStorage) => {
  const recent = (version: string, now: number) =>
    Option.match(storedOf(kv.get(KEY)), {
      onNone: () => [],
      onSome: (stored) =>
        stored.version === version ? stored.errors.filter(({ at }) => at > now - SHOWN_FOR) : [],
    });

  return {
    record: (version: string, message: string, now: number) => {
      const others = recent(version, now).filter((each) => each.message !== message);

      kv.put(KEY, { version, errors: [...others, { message, at: now }].slice(-MAX_ERRORS) });
    },
    list: (version: string, now: number) => recent(version, now).map(({ message }) => message),
  };
};
