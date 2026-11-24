import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { beforeAll } from "vitest";
import { openWorkspace, ROOT } from "./workspace.ts";

beforeAll(async () => {
  await runInDurableObject(env.Session.getByName("git-setup"), async (_, state) => {
    const { git } = openWorkspace(state.storage, fetch);

    await git.init({ dir: ROOT });
    await git.diff({ dir: ROOT }).catch(() => "");
  });
});
