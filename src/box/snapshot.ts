import { boxErrorsTag } from "../protocol/box-errors.ts";
import { boxLiveTag } from "../protocol/box-live.ts";
import { boxSnapshotTag, parentOrigin } from "../protocol/box-snapshot.ts";
import { BOX_ERROR_PATH, BOX_LIVE_PATH } from "./app.ts";

export const shellOrigin = (vars: { readonly APP_ORIGIN?: string | undefined }) =>
  parentOrigin(vars.APP_ORIGIN);

const isHtml = (response: Response) => {
  if (response.status < 200 || response.status >= 300 || response.status === 204) {
    return false;
  }

  if (response.body === null) {
    return false;
  }

  const contentType = response.headers.get("Content-Type")?.toLowerCase() ?? "";

  if (!contentType.includes("text/html")) {
    return false;
  }

  return response.headers.get("Content-Encoding") === null;
};

const withTag = (response: Response, tag: string) => {
  if (!isHtml(response)) {
    return response;
  }

  return new HTMLRewriter()
    .onDocument({
      end(end) {
        end.append(tag, { html: true });
      },
    })
    .transform(response);
};

export const withBoxSnapshotBridge = (response: Response, parent: string) =>
  withTag(response, boxSnapshotTag(parent));

export const withBoxLive = (response: Response, version: string) =>
  withTag(response, boxLiveTag(BOX_LIVE_PATH, version));

export const withBoxErrors = (response: Response, version: string) => {
  if (!isHtml(response)) {
    return response;
  }

  let placed = false;

  return new HTMLRewriter()
    .on("*", {
      element(element) {
        if (placed || element.tagName === "html") {
          return;
        }

        placed = true;

        const tag = boxErrorsTag(BOX_ERROR_PATH, version);

        if (element.tagName === "head") {
          element.prepend(tag, { html: true });
        } else {
          element.before(tag, { html: true });
        }
      },
    })
    .transform(response);
};

const navigation = (request: Request) => {
  const mode = request.headers.get("Sec-Fetch-Mode");
  const dest = request.headers.get("Sec-Fetch-Dest");

  if (mode !== null || dest !== null) {
    return mode === "navigate" || dest === "document" || dest === "iframe";
  }

  return (request.headers.get("Accept") ?? "").includes("text/html");
};

export const appDocument = (request: Request, pathname: string) => {
  if (request.method !== "GET" || pathname.startsWith("/_box/")) {
    return false;
  }

  return pathname === "/" || pathname === "/index.html" || navigation(request);
};
