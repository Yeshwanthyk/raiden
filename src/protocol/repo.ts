import { Schema } from "effect";

export const Repo = Schema.String.check(
  Schema.isPattern(/^(?!\.+\/)[A-Za-z0-9_.-]{1,100}\/(?!\.+$)[A-Za-z0-9_.-]{1,100}$/u),
);
