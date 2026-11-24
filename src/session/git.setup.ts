import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { beforeAll } from "vitest";
import { ROOT, openWorkspace } from "./workspace.ts";

beforeAll(async () => {
  await runInDurableObject(env.Session.getByName("git-setup"), async (_, state) => {
    await openWorkspace(state.storage, fetch).git.init({ dir: ROOT });
  });
});
