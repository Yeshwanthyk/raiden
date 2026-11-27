const RETRY_MS = 250;

const probe = async (port: Pick<Fetcher, "fetch">, url: string, remaining: number) => {
  const controller = new AbortController();
  const { promise: expired, resolve } = Promise.withResolvers<undefined>();

  const timer = setTimeout(() => {
    resolve(undefined);
    controller.abort();
  }, remaining);

  try {
    return await Promise.race([port.fetch(url, { signal: controller.signal }), expired]);
  } catch {
    return undefined;
  } finally {
    clearTimeout(timer);
  }
};

export const waitForContainer = async (
  port: Pick<Fetcher, "fetch">,
  url: string,
  timeoutMs: number,
) => {
  const deadline = Date.now() + timeoutMs;
  let remaining = deadline - Date.now();

  while (remaining > 0) {
    const answer = await probe(port, url, remaining);

    remaining = deadline - Date.now();

    if (remaining <= 0) {
      break;
    }

    if (answer?.ok) {
      return true;
    }

    await new Promise<void>((resolve) => {
      setTimeout(resolve, Math.min(RETRY_MS, remaining));
    });
    remaining = deadline - Date.now();
  }

  return false;
};
