import { existsSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

const root = join(import.meta.dirname, "..");

const stateRoot = join(root, ".wrangler", "state", "v3");

const homeDir = join(stateRoot, "do", "raiden-Home");

const sessionDir = join(stateRoot, "do", "raiden-Session");

const r2FilesDir = join(stateRoot, "r2", "raiden-files");

const r2MetaDir = join(stateRoot, "r2", "miniflare-R2BucketObject");

let clearedHome = 0;

if (existsSync(homeDir)) {
  for (const name of readdirSync(homeDir)) {
    if (!name.endsWith(".sqlite") || name === "metadata.sqlite") {
      continue;
    }

    const db = new DatabaseSync(join(homeDir, name));

    try {
      for (const table of ["sessions", "projects", "creates"]) {
        const exists = db
          .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?")
          .get(table);

        if (exists !== undefined) {
          db.exec(`DELETE FROM ${table}`);
        }
      }

      clearedHome += 1;
    } finally {
      db.close();
    }
  }
}

let removedSessions = 0;

if (existsSync(sessionDir)) {
  for (const name of readdirSync(sessionDir)) {
    rmSync(join(sessionDir, name), { recursive: true, force: true });
    removedSessions += 1;
  }
}

let removedR2 = 0;

if (existsSync(r2FilesDir)) {
  for (const name of readdirSync(r2FilesDir)) {
    rmSync(join(r2FilesDir, name), { recursive: true, force: true });
    removedR2 += 1;
  }
}

if (existsSync(r2MetaDir)) {
  for (const name of readdirSync(r2MetaDir)) {
    if (!name.endsWith(".sqlite") || name === "metadata.sqlite") {
      continue;
    }

    const db = new DatabaseSync(join(r2MetaDir, name));

    try {
      const exists = db
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = '_mf_objects'")
        .get();

      if (exists !== undefined) {
        db.exec("DELETE FROM _mf_objects");
      }
    } finally {
      db.close();
    }
  }
}

console.log(
  `reset local state: cleared ${clearedHome} Home db(s) (vault/settings/skills preserved), removed ${removedSessions} Session DO file(s), removed ${removedR2} R2 file(s)`,
);
