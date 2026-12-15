import { Option, Schema } from "effect";
import { RaidenAuth } from "app-raidenauth";
import { listSessions } from "../../src/protocol/client.ts";
import type { Origin } from "../../src/protocol/client.ts";

export type SavedConnection = {
  readonly baseUrl: string;
  readonly signedIn: boolean;
};

const nativeAuth = new RaidenAuth();

const foregroundListeners = new Set<() => void>();

let foregroundBound = false;

export const subscribeForeground = (listener: () => void) => {
  if (!foregroundBound) {
    foregroundBound = true;
    nativeAuth.onForeground(() => {
      for (const callback of foregroundListeners) {
        callback();
      }
    });
  }

  foregroundListeners.add(listener);

  return () => {
    foregroundListeners.delete(listener);
  };
};

export const normalizeHttpsUrl = (raw: string) => {
  const trimmed = raw.trim();

  if (trimmed === "") {
    return undefined;
  }

  try {
    const parsed = new URL(trimmed.includes("://") ? trimmed : `https://${trimmed}`);

    if (parsed.protocol !== "https:" || parsed.hostname === "") {
      return undefined;
    }

    return parsed.origin;
  } catch {
    return undefined;
  }
};

export const loadSavedConnection = () => {
  const baseUrl = nativeAuth.loadBaseUrl();

  return {
    baseUrl,
    signedIn: baseUrl !== "" && nativeAuth.loadToken() !== "",
  } satisfies SavedConnection;
};

export const originFor = (baseUrl: string) => {
  const token = nativeAuth.loadToken();

  const headers: Readonly<Record<string, string>> =
    token === "" ? {} : { "cf-access-token": token };

  return { base: baseUrl, headers } satisfies Origin;
};

const HttpFailure = Schema.Struct({
  status: Schema.Number,
  message: Schema.String,
});

const httpFailureOf = Schema.decodeUnknownOption(HttpFailure);

export const isUnauthorized = (cause: unknown) => {
  const parsed = httpFailureOf(cause);

  if (Option.isNone(parsed)) {
    return false;
  }

  return (
    parsed.value.status === 401 ||
    parsed.value.status === 403 ||
    (parsed.value.status === 200 && parsed.value.message.includes("<"))
  );
};

const messageOf = Schema.decodeUnknownOption(Schema.Struct({ message: Schema.String }));

export const errorMessage = (cause: unknown) =>
  Option.match(messageOf(cause), {
    onNone: () => String(cause),
    onSome: (found) => found.message,
  });

export const reportFailure = (
  cause: unknown,
  onUnauthorized: () => void,
  show: (message: string) => void,
) => {
  if (isUnauthorized(cause)) {
    onUnauthorized();
  } else {
    show(errorMessage(cause));
  }
};

export const verifyConnection = async (baseUrl: string) => {
  await listSessions(originFor(baseUrl));
};

export const connectWithToken = async (rawUrl: string, token: string) => {
  const baseUrl = normalizeHttpsUrl(rawUrl);

  if (baseUrl === undefined) {
    throw new Error("Enter a valid https:// Raiden URL.");
  }

  if (token.trim() === "") {
    throw new Error("Paste a Cloudflare Access token or use Sign in with Access.");
  }

  if (!nativeAuth.saveConnection(baseUrl, token)) {
    throw new Error("Could not store credentials in iOS Keychain.");
  }

  try {
    await verifyConnection(baseUrl);
  } catch (error) {
    nativeAuth.clearConnection();
    throw error;
  }

  return { baseUrl, signedIn: true } satisfies SavedConnection;
};

export const connectWithAccessLogin = async (rawUrl: string) => {
  const baseUrl = normalizeHttpsUrl(rawUrl);

  if (baseUrl === undefined) {
    throw new Error("Enter a valid https:// Raiden URL.");
  }

  const completed = await nativeAuth.presentAccessLogin(baseUrl);

  if (!completed) {
    return undefined;
  }

  try {
    await verifyConnection(baseUrl);
  } catch (error) {
    nativeAuth.clearConnection();
    throw error;
  }

  return { baseUrl, signedIn: true } satisfies SavedConnection;
};

export const readClipboard = () => nativeAuth.readClipboard();

export const writeClipboard = (text: string) => {
  nativeAuth.writeClipboard(text);
};

export const openExternalUrl = (url: string) => nativeAuth.openExternalUrl(url);

export const loadPreference = (key: string) => nativeAuth.loadPreference(key);

export const savePreference = (key: string, value: string) => {
  nativeAuth.savePreference(key, value);
};

export const pickAttachment = () => nativeAuth.pickAttachment();

const BASE64_CHARS = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

export const base64ToBytes = (base64: string) => {
  const clean = base64.replaceAll(/[^A-Za-z0-9+/=]/gu, "");
  const pad = clean.endsWith("==") ? 2 : clean.endsWith("=") ? 1 : 0;
  const out = new Uint8Array(Math.max(0, Math.floor((clean.length * 3) / 4) - pad));
  let pos = 0;

  for (let i = 0; i < clean.length; i += 4) {
    const c1 = BASE64_CHARS.indexOf(clean[i] ?? "A");
    const c2 = BASE64_CHARS.indexOf(clean[i + 1] ?? "A");
    const c3 = BASE64_CHARS.indexOf(clean[i + 2] ?? "=");
    const c4 = BASE64_CHARS.indexOf(clean[i + 3] ?? "=");
    const n = (c1 << 18) | (c2 << 12) | ((c3 < 0 ? 0 : c3) << 6) | (c4 < 0 ? 0 : c4);

    if (pos < out.length) {
      out[pos++] = (n >> 16) & 0xff;
    }

    if (c3 >= 0 && pos < out.length) {
      out[pos++] = (n >> 8) & 0xff;
    }

    if (c4 >= 0 && pos < out.length) {
      out[pos++] = n & 0xff;
    }
  }

  return out;
};

export const signOutConnection = () => {
  nativeAuth.clearConnection();
};

export const nextIdempotencyKey = (prefix: string) =>
  `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
