import { Schema } from "effect";

export const BOX_CHANGE_EVENT = "box-change";

export const BOX_DELETED_CODE = 4410;

export const BoxLiveNotice = Schema.Union([
  Schema.Struct({ type: Schema.Literal("app"), version: Schema.String }),
  Schema.Struct({ type: Schema.Literal("data") }),
]);

export type BoxLiveNotice = typeof BoxLiveNotice.Type;

export const decodeBoxLiveNotice = Schema.decodeUnknownOption(Schema.fromJsonString(BoxLiveNotice));

const liveSource = (path: string, version: string) => String.raw`(() => {
  if (window.__raidenBoxLive) return;
  window.__raidenBoxLive = true;

  const VERSION = ${JSON.stringify(version)};

  let delay = 1000;
  let retry = 0;
  let timer = 0;
  let socket;

  const changed = () => {
    if (timer) return;
    timer = setTimeout(() => {
      timer = 0;
      window.dispatchEvent(new Event("${BOX_CHANGE_EVENT}"));
    }, 100);
  };

  const connect = () => {
    clearTimeout(retry);
    if (socket) return;
    const current = new WebSocket(location.origin.replace(/^http/, "ws") + "${path}");
    socket = current;
    current.addEventListener("open", () => {
      delay = 1000;
      changed();
    });
    current.addEventListener("message", (event) => {
      const notice = JSON.parse(event.data);
      if (notice.type === "data") changed();
      else if (notice.version !== "" && notice.version !== VERSION) location.reload();
    });
    current.addEventListener("close", (event) => {
      if (event.code === ${BOX_DELETED_CODE}) return;
      socket = undefined;
      retry = setTimeout(connect, delay);
      delay = Math.min(delay * 2, 30000);
    });
  };

  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") connect();
  });
  window.addEventListener("online", connect);
  connect();
})();`;

export const boxLiveTag = (path: string, version: string) =>
  `<script data-raiden-box-live="1">${liveSource(path, version)}</script>`;
