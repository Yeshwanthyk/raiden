import { boxSnapshotTag, parentOrigin } from "../protocol/box-snapshot.ts";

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

export const withBoxSnapshotBridge = (response: Response, parent: string) => {
  if (!isHtml(response)) {
    return response;
  }

  const tag = boxSnapshotTag(parent);

  return new HTMLRewriter()
    .onDocument({
      end(end) {
        end.append(tag, { html: true });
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
