import { iOS } from "nitro-core";
import type { View } from "nitro-ui-renderer/hybrids";

export * from "#nitro/RaidenWebView";

@iOS({ language: "swift", implementation: { className: "HybridRaidenWebView" } })
export declare class RaidenWebView extends View {
  public constructor();
  loadUrl(url: string, blockedOrigin: string): void;
  loadHtml(html: string, blockedOrigin: string): void;
  reload(): void;
  setAnnotateMode(enabled: boolean): void;
  setOnAnnotation(listener: (payloadJson: string) => void): void;
  setOnLoadState(listener: (state: string) => void): void;
}
