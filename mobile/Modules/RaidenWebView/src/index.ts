import { registerView, viewPropsSetters } from "nitro-ui-renderer";
import type { SharedViewProps } from "nitro-ui-renderer";
import { RaidenWebView } from "./RaidenWebView.nitro.ts";

export { RaidenWebView };

export interface NativeWebViewProps extends SharedViewProps {
  url?: string;
  html?: string;
  blockedOrigin: string;
  annotateMode?: boolean;
  reloadSeq?: number;
  onAnnotation?: (payloadJson: string) => void;
  onLoadState?: (state: string) => void;
}

declare module "nitro-ui-renderer" {
  interface ViewDefinitionMap {
    RaidenWebView: { view: RaidenWebView; props: NativeWebViewProps };
  }
}

const lastUrl = new WeakMap<RaidenWebView, string>();
const lastHtml = new WeakMap<RaidenWebView, string>();
const lastBlocked = new WeakMap<RaidenWebView, string>();

export const NativeWebView = registerView("RaidenWebView", () => new RaidenWebView(), {
  ...viewPropsSetters,
  url: (view, url, prev) => {
    const next = url ?? "";

    lastUrl.set(view, next);

    if (next !== "" && next !== prev) {
      view.loadUrl(next, lastBlocked.get(view) ?? "");
    }
  },
  html: (view, html, prev) => {
    const next = html ?? "";

    lastHtml.set(view, next);

    if (next !== "" && next !== prev) {
      view.loadHtml(next, lastBlocked.get(view) ?? "");
    }
  },
  blockedOrigin: (view, blockedOrigin, prev) => {
    lastBlocked.set(view, blockedOrigin);
    const currentUrl = lastUrl.get(view) ?? "";
    const currentHtml = lastHtml.get(view) ?? "";

    if (blockedOrigin !== prev) {
      if (currentUrl !== "") {
        view.loadUrl(currentUrl, blockedOrigin);
      } else if (currentHtml !== "") {
        view.loadHtml(currentHtml, blockedOrigin);
      }
    }
  },
  annotateMode: (view, enabled) => {
    view.setAnnotateMode(enabled === true);
  },
  reloadSeq: (view, seq, prev) => {
    if (prev !== undefined && seq !== undefined && seq !== prev) {
      view.reload();
    }
  },
  onAnnotation: (view, listener) => {
    if (listener !== undefined) {
      view.setOnAnnotation(listener);
    }
  },
  onLoadState: (view, listener) => {
    if (listener !== undefined) {
      view.setOnLoadState(listener);
    }
  },
});
