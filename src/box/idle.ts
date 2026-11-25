import { Option } from "effect";

export const IDLE_MS = 10 * 60_000;

export const PULL_RETRIES = 3;

export const comeBack = ({
  now,
  lastUsed,
  busy,
}: {
  readonly now: number;
  readonly lastUsed: number;
  readonly busy: number;
}) => {
  if (busy > 0) {
    return Option.some(now + IDLE_MS);
  }

  return now < lastUsed + IDLE_MS ? Option.some(lastUsed + IDLE_MS) : Option.none<number>();
};

export const arm = async (
  storage: Pick<DurableObjectStorage, "getAlarm" | "setAlarm">,
  at: number,
) => {
  if ((await storage.getAlarm()) === null) {
    await storage.setAlarm(at);
  }
};

export const losesFiles = (retryCount: number) => retryCount >= PULL_RETRIES;

export const navigates = (request: Request) =>
  request.method === "GET" &&
  request.headers.get("Sec-Fetch-Mode") === "navigate" &&
  request.headers.get("Sec-Fetch-Dest") === "document" &&
  request.headers.get("Upgrade") === null;

export const shared = async <K, A>(
  running: Map<K, Promise<A>>,
  key: K,
  start: () => Promise<A>,
) => {
  const held = running.get(key);

  if (held !== undefined) {
    return held;
  }

  const started = start().finally(() => running.delete(key));

  running.set(key, started);

  return started;
};
