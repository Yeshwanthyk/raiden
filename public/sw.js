const VERSION = "1";

const CACHE = `raiden-offline-${VERSION}`;

const SHELL = "/";

const SAVED_DB = "raiden-offline";

const cachesOf = () => (typeof caches === "undefined" ? undefined : caches);

const cacheable = (url) =>
  url.origin === self.location.origin &&
  !url.pathname.startsWith("/api/") &&
  !url.pathname.startsWith("/mcp") &&
  !url.pathname.startsWith("/hooks/") &&
  !url.pathname.startsWith("/cdn-cgi/");

const shellAssets = (html) =>
  [...html.matchAll(/(?:src|href)="(\/[^"]*)"/gu)].flatMap((match) =>
    cacheable(new URL(match[1], self.location.origin)) ? [match[1]] : [],
  );

const precache = async () => {
  const store = await cachesOf()?.open(CACHE);

  if (store === undefined) {
    return;
  }

  const response = await fetch(SHELL, { cache: "reload", credentials: "same-origin" });

  if (!response.ok) {
    return;
  }

  await store.put(SHELL, response.clone());
  await Promise.all(
    shellAssets(await response.text()).map((path) => store.add(path).catch(() => undefined)),
  );
};

self.addEventListener("install", (event) => {
  event.waitUntil(precache().catch(() => undefined));
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      const store = await cachesOf()?.open(CACHE);

      if (store === undefined) {
        return;
      }

      for (const name of await caches.keys()) {
        if (name.startsWith("raiden-offline-") && name !== CACHE) {
          await caches.delete(name);
        }
      }

      await self.clients.claim();
    })().catch(() => undefined),
  );
});

const loginPage = (response) => {
  try {
    return new URL(response.url).host.endsWith("cloudflareaccess.com");
  } catch {
    return false;
  }
};

const refused = (response) =>
  response.type === "opaqueredirect" ||
  response.status === 401 ||
  response.status === 403 ||
  loginPage(response);

const forgetSaved = () =>
  new Promise((resolve) => {
    try {
      const request = indexedDB.deleteDatabase(SAVED_DB);

      request.onsuccess = () => resolve();
      request.onerror = () => resolve();
      request.onblocked = () => resolve();
    } catch {
      resolve();
    }
  });

const tellClients = async () => {
  const clients = await self.clients.matchAll({ includeUncontrolled: true, type: "window" });

  for (const client of clients) {
    client.postMessage({ type: "raiden:offline-cleared" });
  }
};

const dropRefused = async () => {
  await forgetSaved();
  await tellClients();
};

const fallback = async (store, request) => {
  const cached = await store.match(request, { ignoreSearch: true });

  if (cached !== undefined) {
    return cached;
  }

  return request.mode === "navigate" ? store.match(SHELL) : undefined;
};

const respond = async (event) => {
  const store = await cachesOf()?.open(CACHE);

  if (store === undefined) {
    return fetch(event.request);
  }

  try {
    const response = await fetch(event.request);

    if (refused(response)) {
      await dropRefused();

      return response;
    }

    if (response.ok && response.type === "basic") {
      await store.put(event.request, response.clone()).catch(() => undefined);
    }

    if (response.status >= 500) {
      const held = await fallback(store, event.request);

      if (held !== undefined) {
        return held;
      }
    }

    return response;
  } catch (error) {
    const cached = await fallback(store, event.request);

    if (cached !== undefined) {
      return cached;
    }

    throw error;
  }
};

self.addEventListener("fetch", (event) => {
  const request = event.request;

  if (request.method !== "GET" || request.headers.has("range")) {
    return;
  }

  if (!cacheable(new URL(request.url))) {
    return;
  }

  event.respondWith(respond(event));
});
