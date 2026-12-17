import type { DatabaseSync } from "node:sqlite";

export declare const storageOf: (
  db: DatabaseSync,
  sync: () => Promise<void>,
) => DurableObjectStorage;
