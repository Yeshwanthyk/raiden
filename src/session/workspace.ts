import { Workspace } from "@cloudflare/computer";
import type { WorkspaceRegisteredBackend } from "@cloudflare/computer";
import { createPiTools } from "@cloudflare/computer/tools/pi-ai";
import type { ToolRegistration } from "@earendil-works/pi-durable";
import { ROOT, UNKEPT } from "./root.ts";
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
  fetcher: typeof fetch,
  backends: ReadonlyArray<WorkspaceRegisteredBackend> = [],
) =>
  new Workspace({
    backends: [...backends],
    storage: {
      sql: { exec: (query, ...bindings) => storage.sql.exec(query, ...bindings) },
      transactionSync: (closure) => storage.transactionSync(closure),
    },
    git: projectGit(fetcher),
  });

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
