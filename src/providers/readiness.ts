const RETRY_MS = 250;

const probe = async (
  port: Pick<Fetcher, "fetch">,
  url: string,
  remaining: number,
  retryNonErrors: boolean,
) => {
  const controller = new AbortController();
  const { promise: expired, resolve } = Promise.withResolvers<undefined>();

  const timer = setTimeout(() => {
    resolve(undefined);
    controller.abort();
  }, remaining);

  try {
    return await Promise.race([port.fetch(url, { signal: controller.signal }), expired]);
  } catch (error) {
    if (!retryNonErrors && !(error instanceof Error)) {
      throw error;
    }

    return undefined;
  } finally {
    clearTimeout(timer);
  }
};

export const waitForContainer = async (
  port: Pick<Fetcher, "fetch">,
  url: string,
  timeoutMs: number,
  { retryNonErrors = false } = {},
) => {
  const deadline = Date.now() + timeoutMs;
  let remaining = deadline - Date.now();

  while (remaining > 0) {
    const answer = await probe(port, url, remaining, retryNonErrors);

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

export type ServiceContainer = Pick<
  Container,
  "running" | "images" | "start" | "setInactivityTimeout"
> & {
  getTcpPort: (port: number) => Pick<Fetcher, "fetch">;
};

export const containerStartup = (
  name: "Claude" | "Egress",
  port: number,
  health: string,
  idleMs: number,
  options: Pick<ContainerStartupOptions, "entrypoint" | "instance">,
) => {
  let starting: Promise<void> | undefined;

  const start = async (container: ServiceContainer) => {
    if (!container.running) {
      const image = container.images["app"];

      if (image === undefined) {
        const label = name === "Claude" ? name : "egress";
        throw new Error(`This deploy has no "app" image for the ${label} container.`);
      }

      container.start({ image, enableInternet: true, ...options });
    }

    await container.setInactivityTimeout(idleMs);

    if (
      !(await waitForContainer(container.getTcpPort(port), health, 30_000, {
        retryNonErrors: name === "Egress",
      }))
    ) {
      throw new Error(`${name} container did not become ready in time.`);
    }
  };

  return (container: ServiceContainer) => {
    starting ??= start(container).finally(() => {
      starting = undefined;
    });

    return starting;
  };
};
