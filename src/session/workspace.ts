import { Workspace } from "@cloudflare/computer";
import type { WorkspaceRegisteredBackend } from "@cloudflare/computer";
import { createPiTools } from "@cloudflare/computer/tools/pi-ai";
import type { ToolRegistration } from "@earendil-works/pi-durable";
import { ROOT, UNKEPT } from "./root.ts";
import type { Edit } from "./files.ts";
import { projectGit } from "./tree.ts";

export { ROOT } from "./root.ts";

export const REPLAY_SAFE = new Set(["read", "ls", "find", "grep", "write", "delete"]);

type ToolFs = Parameters<typeof createPiTools>[0]["workspace"]["fs"];

const WRITERS = new Set(["write", "edit", "delete"]);

const LOCKED = [
  { type: "text", text: "The workspace is locked while a pull commits or a fork copies it." },
] as const;

export const UNSYNCED = UNKEPT.map((name) => `**/${name}`);

export const openWorkspace = (
  storage: DurableObjectStorage,
  fetcher?: typeof fetch,
  backends: ReadonlyArray<WorkspaceRegisteredBackend> = [],
) => {
  const options = {
    backends: [...backends],
    storage: {
      sql: { exec: (query, ...bindings) => storage.sql.exec(query, ...bindings) },
      transactionSync: (closure) => storage.transactionSync(closure),
    },
  } satisfies ConstructorParameters<typeof Workspace>[0];

  return new Workspace(fetcher === undefined ? options : { ...options, git: projectGit(fetcher) });
};

const PAGE_BYTES = 1024 * 1024;
const PERMISSIONS = 0o777;

type LocalEdit =
  | Edit
  | { readonly kind: "dir"; readonly path: string }
  | {
      readonly kind: "stream";
      readonly path: string;
      readonly mode: number;
      readonly bytes: ReadableStream<Uint8Array>;
    };

export const openLocalWorkspace = (storage: DurableObjectStorage) => {
  const { fs } = openWorkspace(storage);

  const page = async (offset: number) => {
    const edits: Array<LocalEdit> = [];
    let remaining = PAGE_BYTES;

    for (const entry of await fs.find(ROOT, undefined, { offset, limit: 128 })) {
      const at = await fs.lstat(entry.path);
      const path = entry.path.slice(ROOT.length + 1);

      if (at.isSymbolicLink) {
        edits.push({ kind: "link", path, target: await fs.readlink(entry.path) });
      } else if (at.isDirectory) {
        edits.push({ kind: "dir", path });
      } else {
        const mode = at.mode & PERMISSIONS;
        const content = await fs.readFile(entry.path);

        if (at.size > remaining) {
          edits.push({ kind: "stream", path, mode, bytes: content });
          break;
        }

        edits.push({
          kind: "file",
          path,
          mode,
          bytes: new Uint8Array(await new Response(content).arrayBuffer()),
        });
        remaining -= at.size;
      }
    }

    return edits;
  };

  const land = async (edits: ReadonlyArray<LocalEdit>) => {
    for (const edit of edits) {
      const path = `${ROOT}/${edit.path}`;

      if (edit.kind === "dir") {
        await fs.mkdir(path, { recursive: true });
      } else if (edit.kind === "gone") {
        await fs.rm(path, { recursive: true, force: true });
      } else {
        await fs.mkdir(path.slice(0, path.lastIndexOf("/")), { recursive: true });

        if (edit.kind === "file" || edit.kind === "stream") {
          await fs.writeFile(path, edit.bytes, { mode: edit.mode });
        } else {
          await fs.symlink(edit.target, path);
        }
      }
    }
  };

  const adopt = async (read: (offset: number) => Promise<ReadonlyArray<LocalEdit>>) => {
    await fs.rm(ROOT, { recursive: true, force: true });
    await fs.mkdir(ROOT, { recursive: true });

    for (let offset = 0; ;) {
      const entries = await read(offset);

      if (entries.length === 0) {
        return;
      }

      await land(entries);
      offset += entries.length;
    }
  };

  return { fs, land, page, adopt };
};

export const piTools = (fs: ToolFs) => createPiTools({ workspace: { fs }, root: ROOT });

export const createWorkspaceTools = (fs: ToolFs, writable: () => boolean) => {
  const { tools, execute } = piTools(fs);

  return tools.map((tool) => {
    const registration: ToolRegistration = {
      name: tool.name,
      description: tool.description,
      parameters: tool.parameters,
      replay: REPLAY_SAFE.has(tool.name) ? "safe" : "unsafe",
      execute: async (args, api, context) => {
        if (WRITERS.has(tool.name) && !writable()) {
          return { output: [...LOCKED], isError: true };
        }

        const { content, isError } = await execute(
          { id: api.callId, name: tool.name, arguments: args },
          context.abortSignal === undefined ? {} : { abortSignal: context.abortSignal },
        );

        return { output: content, isError };
      },
    };

    return registration;
  });
};
