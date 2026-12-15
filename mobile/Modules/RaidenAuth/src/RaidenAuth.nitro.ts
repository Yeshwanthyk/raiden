import type { HybridObject } from "nitro-core";
import { iOS } from "nitro-core";

export * from "#nitro/RaidenAuth";

export interface PickedAttachment {
  ok: boolean;
  name: string;
  mimeType: string;
  base64: string;
}

@iOS({ language: "swift", implementation: { className: "HybridRaidenAuth" } })
export declare class RaidenAuth extends HybridObject {
  public constructor();
  saveConnection(baseUrl: string, token: string): boolean;
  loadBaseUrl(): string;
  loadToken(): string;
  clearConnection(): void;
  presentAccessLogin(baseUrl: string): Promise<boolean>;
  readClipboard(): string;
  writeClipboard(text: string): void;
  openExternalUrl(url: string): Promise<boolean>;
  loadPreference(key: string): string;
  savePreference(key: string, value: string): void;
  pickAttachment(): Promise<PickedAttachment>;
  onForeground(listener: () => void): void;
}
