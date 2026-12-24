const PREFIX = "raiden-offline-";

const POINTER = "raiden-shell-pointer";

const POINTER_URL = "/__raiden_shell__";

const SHELL = "/";

const SAVED_DB = "raiden-offline";

let current;

const cacheable = (url) =>
  url.origin === self.location.origin &&
  !url.pathname.startsWith("/api/") &&
  !url.pathname.startsWith("/mcp") &&
  !url.pathname.startsWith("/hooks/") &&
  !url.pathname.startsWith("/cdn-cgi/") &&
  !url.pathname.startsWith("/__raiden");

const shellAssets = (html) =>
  [...html.matchAll(/(?:src|href)="(\/[^"]*)"/gu)].flatMap((match) =>
    cacheable(new URL(match[1], self.location.origin)) ? [match[1]] : [],
  );

const isHtml = (response) => (response.headers.get("content-type") ?? "").includes("text/html");

const versionOf = async (text) => {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));

  return [...new Uint8Array(digest)]
    .slice(0, 6)
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
};

const pointTo = async (name) => {
  const store = await caches.open(POINTER);

  await store.put(POINTER_URL, new Response(name));
};

const shellCache = async () => {
  if (current !== undefined) {
    return current;
  }

  const store = await caches.open(POINTER);
  const held = await store.match(POINTER_URL);

  current = held === undefined ? undefined : (await held.text()).trim();

  return current;
};

const dropOthers = async (name) => {
  for (const key of await caches.keys()) {
    if (key.startsWith(PREFIX) && key !== name) {
      await caches.delete(key);
    }
  }
};

const promote = async (html) => {
  const name = PREFIX + (await versionOf(html));

  if (name === (await shellCache())) {
    return name;
  }

  const paths = shellAssets(html);

  const answers = await Promise.all(
    paths.map((path) => fetch(path, { cache: "reload", credentials: "same-origin" })),
  );

  if (answers.some((answer) => !answer.ok || isHtml(answer))) {
    return undefined;
  }

  const store = await caches.open(name);

  await store.put(SHELL, new Response(html, { headers: { "content-type": "text/html" } }));
  await Promise.all(answers.map((answer, index) => store.put(paths[index], answer)));
  current = name;

  await pointTo(name);
  await dropOthers(name);

  return name;
};

const refreshFrom = async (response) => {
  const html = await response.text();

  await promote(html);
};

const precache = async () => {
  const shell = await fetch(SHELL, { cache: "reload", credentials: "same-origin" });

  if (!shell.ok) {
    throw new Error("shell answered " + shell.status);
  }

  if ((await promote(await shell.text())) === undefined) {
    throw new Error("an asset is missing, so this build is not complete");
  }
};

self.addEventListener("install", (event) => {
  event.waitUntil(precache().then(() => self.skipWaiting()));
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      const name = await shellCache();

      for (const key of await caches.keys()) {
        if (key.startsWith(PREFIX) && key !== name) {
          await caches.delete(key);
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

const tellClients = async () => {
  const clients = await self.clients.matchAll({ includeUncontrolled: true, type: "window" });

  for (const client of clients) {
    client.postMessage({ type: "raiden:offline-cleared" });
  }
};

const erase = () =>
  new Promise((resolve) => {
    try {
      const request = indexedDB.deleteDatabase(SAVED_DB);

      request.onsuccess = () => resolve();
      request.onerror = () => resolve();
      request.onblocked = () => void tellClients();
    } catch {
      resolve();
    }
  });

const forgetSaved = async () => {
  await tellClients();
  await erase();
};

const fallback = async (store, request) => {
  const cached = await store.match(request, { ignoreSearch: true });

  if (cached !== undefined) {
    return cached;
  }

  return request.mode === "navigate" ? store.match(SHELL) : undefined;
};

const respond = async (event) => {
  const name = await shellCache();
  const store = name === undefined ? undefined : await caches.open(name);

  if (store === undefined) {
    return fetch(event.request);
  }

  try {
    const response = await fetch(event.request);

    if (refused(response)) {
      event.waitUntil(forgetSaved().catch(() => undefined));

      return response;
    }

    if (event.request.mode === "navigate") {
      if (response.ok && isHtml(response)) {
        event.waitUntil(refreshFrom(response.clone()).catch(() => undefined));
      }
    } else if (response.ok && response.type === "basic" && !isHtml(response)) {
      event.waitUntil(store.put(event.request, response.clone()).catch(() => undefined));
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
