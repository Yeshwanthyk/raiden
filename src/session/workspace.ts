import { Workspace } from "@cloudflare/computer";
import type { WorkspaceRegisteredBackend } from "@cloudflare/computer";
import { createGitClient } from "@cloudflare/computer/git";
import { createPiTools } from "@cloudflare/computer/tools/pi-ai";
import type { ToolRegistration } from "@earendil-works/pi-durable";
import { ROOT } from "./root.ts";

export { ROOT } from "./root.ts";

export const REPLAY_SAFE = new Set(["read", "ls", "find", "grep", "write", "delete"]);

const WRITERS = new Set(["write", "edit", "delete"]);

const LOCKED = [
  { type: "text", text: "The workspace is locked while a ship commits or a fork copies it." },
] as const;

export const UNSYNCED = ["**/node_modules", "**/.pnpm-store"];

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
    git: createGitClient({ fetch: fetcher }),
  });

export const piTools = (workspace: Workspace) =>
  createPiTools({ workspace: { fs: workspace.fs }, root: ROOT });

export const createWorkspaceTools = (workspace: Workspace, writable: () => boolean) => {
  const { tools, execute } = piTools(workspace);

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
