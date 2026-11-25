import type { Workspace } from "@cloudflare/computer";
import { ENDED, framesOf } from "./files.ts";
import type { Edit } from "./files.ts";
import { Diff } from "./diff.ts";
import { ROOT, UNKEPT } from "./root.ts";
import { projectTree } from "./tree.ts";

const EXCLUDE = [".git", ...UNKEPT].flatMap((name) => [name, `**/${name}`]);

const PERMISSIONS = 0o777;

const changesIn = async (workspace: Workspace) => {
  const tree = await projectTree(workspace);

  try {
    const status = await tree.git.status({ dir: ROOT });

    return { status, full: tree.full() };
  } catch (error) {
    if (!tree.full()) {
      throw error;
    }

    return { status: [], full: true };
  }
};

const read = async (workspace: Workspace, base: string) => {
  const { status, full } = await changesIn(workspace);

  const head = await workspace.git.revParse({ dir: ROOT, ref: "HEAD" });

  return { changes: full || status.length > 0, ahead: head !== base };
};

const editsIn = async function* (workspace: Workspace) {
  for (const entry of await workspace.fs.find(ROOT, undefined, { exclude: EXCLUDE })) {
    const at = await workspace.fs.lstat(entry.path);

    const path = entry.path.slice(ROOT.length + 1);

    if (at.isSymbolicLink) {
      const edit: Edit = { kind: "link", path, target: await workspace.fs.readlink(entry.path) };

      yield edit;
    } else if (at.isFile) {
      const content = await workspace.fs.readFile(entry.path);

      const edit: Edit = {
        kind: "file",
        path,
        mode: at.mode & PERMISSIONS,
        bytes: new Uint8Array(await new Response(content).arrayBuffer()),
      };

      yield edit;
    }
  }
};

const framesIn = async function* (workspace: Workspace) {
  for await (const edit of editsIn(workspace)) {
    yield* framesOf([edit]);
  }

  yield ENDED;
};

export const openLegacy = (workspace: Workspace) => ({
  inspect: async (base: string) =>
    read(workspace, base).catch(() => ({ changes: false, ahead: false })),
  unshipped: async (base: string) => {
    try {
      const { changes, ahead } = await read(workspace, base);

      return changes || ahead ? ("changed" as const) : ("clean" as const);
    } catch {
      return "unreadable" as const;
    }
  },
  diff: async (base: string) => {
    const tree = await projectTree(workspace);

    const unreadable = () =>
      Diff.cases.unreadable.make({ reason: tree.full() ? "too_many_files" : "failed" });

    try {
      const patch = await tree.git.diff({ dir: ROOT, ref: base });

      if (tree.full()) {
        return unreadable();
      }

      return patch === "" ? Diff.cases.clean.make({}) : Diff.cases.changed.make({ patch });
    } catch {
      return unreadable();
    }
  },
  agents: async () => workspace.fs.readFile(`${ROOT}/AGENTS.md`, "utf8").catch(() => undefined),
  files: async () => {
    await workspace.fs.stat(`${ROOT}/.git`);

    const frames = framesIn(workspace);

    return new ReadableStream<Uint8Array>({
      pull: async (controller) => {
        const next = await frames.next();

        if (next.done === true) {
          controller.close();
        } else {
          controller.enqueue(next.value);
        }
      },
    });
  },
});

export type Old = ReturnType<typeof openLegacy>;
