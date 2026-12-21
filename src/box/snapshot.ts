import { BOX_SNAPSHOT_TAG } from "../protocol/box-snapshot.ts";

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

export const withBoxSnapshotBridge = (response: Response) => {
  if (!isHtml(response)) {
    return response;
  }

  return new HTMLRewriter()
    .onDocument({
      end(end) {
        end.append(BOX_SNAPSHOT_TAG, { html: true });
      },
    })
    .transform(response);
};

export const appRootDocument = (method: string, pathname: string) =>
  method === "GET" && (pathname === "/" || pathname === "/index.html");
