import type { QueueChange } from "../protocol/session.ts";
import { MCP, ownersOwn } from "./words.ts";

type Item = { readonly id: number; readonly mode: "steer" | "followUp" | "write" };

type Placing = Extract<QueueChange, { readonly action: "mode" | "move" }>;

export const ownersItem = (key: string | undefined) =>
  key !== undefined && (ownersOwn(key) || key.startsWith(MCP));

const afterLast = (items: ReadonlyArray<Item>, mode: Item["mode"]) =>
  items.findLastIndex((item) => item.mode === mode) + 1;

export const placeOf = (items: ReadonlyArray<Item>, change: Placing) => {
  const item = items.find(({ id }) => id === change.id);

  const rest = items.filter(({ id }) => id !== change.id);

  if (item === undefined) {
    return -1;
  }

  if (change.action === "mode") {
    return afterLast(rest, "steer");
  }

  return change.before === null
    ? afterLast(rest, item.mode)
    : rest.findIndex(({ id, mode }) => id === change.before && mode === item.mode);
};
