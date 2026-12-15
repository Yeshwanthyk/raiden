import { Hex } from "effect/encoding";

export const sha256Bytes = async (bytes: Uint8Array<ArrayBuffer>) =>
  Hex.encode(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)));

export const sha256 = (text: string) => sha256Bytes(new TextEncoder().encode(text));
