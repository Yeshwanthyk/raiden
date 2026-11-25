import { claudeFrom } from "./claude/container.ts";

export const bridgesOf = (env: Pick<Env, "Claude">) => ({ claude: claudeFrom(env.Claude) });

export type Bridges = Partial<ReturnType<typeof bridgesOf>>;
