const BRIDGE_SOURCE = String.raw`(() => {
  if (window.__raidenAnnotateBridge) return;
  window.__raidenAnnotateBridge = true;

  const HOST = "raiden-preview-host";
  const BRIDGE = "raiden-preview-bridge";
  const ATTR = "data-raiden-annotate-root";

  let active = false;
  let parentOrigin = "";
  let pins = [];
  let hovered = null;
  let touchStart = null;
  let suppressClickUntil = 0;

  const root = document.createElement("div");
  root.setAttribute(ATTR, "1");
  root.style.cssText =
    "position:fixed;inset:0;z-index:2147483647;pointer-events:none;overflow:hidden;";
  const shadow = root.attachShadow({ mode: "open" });

  const style = document.createElement("style");
  style.textContent = [
    ":host{all:initial}",
    ".ra-box{position:fixed;display:none;border:2px solid #2563eb;background:rgba(37,99,235,0.12);border-radius:4px;box-sizing:border-box;pointer-events:none;transition:opacity 120ms ease}",
    ".ra-box.flash{border-color:#f59e0b;background:rgba(245,158,11,0.18)}",
    ".ra-label{position:fixed;display:none;max-width:280px;padding:3px 7px;border-radius:5px;background:#111827;color:#f9fafb;font:500 11px/1.35 ui-monospace,SFMono-Regular,Menlo,monospace;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;box-shadow:0 4px 12px rgba(0,0,0,0.28);pointer-events:none}",
    ".ra-pins{position:fixed;inset:0;pointer-events:none}",
    ".ra-pin{position:fixed;width:22px;height:22px;margin:-11px 0 0 -11px;border-radius:999px;border:2px solid #fff;background:#2563eb;color:#fff;font:700 11px/1 ui-sans-serif,system-ui,-apple-system,sans-serif;display:grid;place-items:center;box-shadow:0 2px 8px rgba(0,0,0,0.3);pointer-events:auto;cursor:pointer;padding:0;touch-action:manipulation}",
    ".ra-pin[data-selected='true']{background:#d97706;transform:scale(1.12)}",
  ].join("");

  const box = document.createElement("div");
  box.className = "ra-box";

  const label = document.createElement("div");
  label.className = "ra-label";

  const pinLayer = document.createElement("div");
  pinLayer.className = "ra-pins";

  shadow.append(style, box, label, pinLayer);

  const mount = () => {
    const host = document.documentElement || document.body;
    if (host && !root.isConnected) {
      host.appendChild(root);
    }
  };
  mount();

  const currentPath = () => location.pathname + location.search + location.hash;

  const viewportOf = () => ({
    width: Math.round(window.innerWidth || 0),
    height: Math.round(window.innerHeight || 0),
  });

  const post = (payload) => {
    if (!parentOrigin || !window.parent || window.parent === window) return;
    try {
      window.parent.postMessage(payload, parentOrigin);
    } catch {}
  };

  const emitReady = () => {
    post({
      source: BRIDGE,
      type: "ready",
      path: currentPath(),
      title: (document.title || "").slice(0, 120),
      viewport: viewportOf(),
    });
  };

  const esc = (value) => {
    if (typeof CSS !== "undefined" && typeof CSS.escape === "function") {
      return CSS.escape(value);
    }
    return String(value).replace(/[^a-zA-Z0-9_-]/g, "\\$&");
  };

  const unique = (selector, el) => {
    try {
      return document.querySelectorAll(selector).length === 1 && document.querySelector(selector) === el;
    } catch {
      return false;
    }
  };

  const selectorOf = (el) => {
    if (!el || el.nodeType !== 1) return "";
    const testId = el.getAttribute("data-testid") || el.getAttribute("data-test-id");
    if (testId) {
      const s = '[data-testid="' + testId.replace(/"/g, '\\"') + '"]';
      if (unique(s, el)) return s;
    }
    if (el.id && !/^\d/.test(el.id) && el.id.length <= 48) {
      const s = "#" + esc(el.id);
      if (unique(s, el)) return s;
    }
    const parts = [];
    let cur = el;
    let depth = 0;
    while (cur && cur.nodeType === 1 && cur !== document.documentElement && depth < 5) {
      const tag = cur.tagName.toLowerCase();
      if (cur.id && !/^\d/.test(cur.id) && cur.id.length <= 48) {
        parts.unshift("#" + esc(cur.id));
        const joined = parts.join(" > ");
        if (unique(joined, el)) return joined;
      }
      let seg = tag;
      const classes = Array.from(cur.classList || [])
        .filter((c) => c.length > 0 && c.length <= 32 && !/[:[\]/]/.test(c))
        .slice(0, 2);
      if (classes.length > 0) {
        seg += "." + classes.map(esc).join(".");
      }
      const parent = cur.parentElement;
      if (parent) {
        const siblings = Array.from(parent.children).filter((child) => child.tagName === cur.tagName);
        if (siblings.length > 1) {
          seg += ":nth-of-type(" + (siblings.indexOf(cur) + 1) + ")";
        }
      }
      parts.unshift(seg);
      const candidate = parts.join(" > ");
      if (unique(candidate, el)) return candidate;
      cur = parent;
      depth += 1;
    }
    return parts.join(" > ") || el.tagName.toLowerCase();
  };

  const clip = (value, max) => {
    const clean = String(value || "").replace(/\s+/g, " ").trim();
    return clean.length > max ? clean.slice(0, max - 1) + "…" : clean;
  };

  const describe = (el) => {
    const rect = el.getBoundingClientRect();
    const tag = el.tagName.toLowerCase();
    const role = clip(el.getAttribute("role") || "", 40);
    const name = clip(
      el.getAttribute("aria-label") ||
        el.getAttribute("placeholder") ||
        el.getAttribute("alt") ||
        el.getAttribute("title") ||
        "",
      80,
    );
    const text = clip(el.innerText || el.textContent || "", 120);
    return {
      selector: selectorOf(el),
      tag,
      role: role || undefined,
      name: name || undefined,
      text: text || undefined,
      path: currentPath(),
      rect: {
        x: Math.round(rect.left),
        y: Math.round(rect.top),
        width: Math.round(rect.width),
        height: Math.round(rect.height),
      },
      viewport: viewportOf(),
    };
  };

  const showBox = (el, flash) => {
    if (!el || !el.isConnected) {
      box.style.display = "none";
      label.style.display = "none";
      return;
    }
    mount();
    const r = el.getBoundingClientRect();
    if (r.width === 0 && r.height === 0) {
      box.style.display = "none";
      label.style.display = "none";
      return;
    }
    box.className = flash ? "ra-box flash" : "ra-box";
    box.style.display = "block";
    box.style.left = r.left + "px";
    box.style.top = r.top + "px";
    box.style.width = r.width + "px";
    box.style.height = r.height + "px";

    const tag = el.tagName.toLowerCase();
    const snippet = clip(el.getAttribute("aria-label") || el.innerText || el.textContent || "", 36);
    label.textContent = snippet ? "<" + tag + '> "' + snippet + '"' : "<" + tag + ">";
    label.style.display = "block";
    const top = r.top >= 28 ? r.top - 24 : Math.min(window.innerHeight - 26, r.bottom + 6);
    const left = Math.max(6, Math.min(window.innerWidth - 200, r.left));
    label.style.top = Math.max(4, top) + "px";
    label.style.left = left + "px";
  };

  const hideBox = () => {
    hovered = null;
    box.style.display = "none";
    label.style.display = "none";
  };

  const elementAt = (x, y) => {
    const el = document.elementFromPoint(x, y);
    if (!el || el === root || root.contains(el)) return null;
    return el;
  };

  const renderPins = () => {
    mount();
    pinLayer.textContent = "";
    const path = currentPath();
    for (const pin of pins) {
      if (pin.path && pin.path !== path) continue;
      if (!pin.selector) continue;
      let el = null;
      try {
        el = document.querySelector(pin.selector);
      } catch {}
      if (!el) continue;
      const r = el.getBoundingClientRect();
      if (r.width === 0 && r.height === 0) continue;
      if (r.bottom < 0 || r.top > window.innerHeight || r.right < 0 || r.left > window.innerWidth) {
        continue;
      }
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "ra-pin";
      btn.textContent = String(pin.index);
      if (pin.selected) btn.setAttribute("data-selected", "true");
      btn.style.left = Math.max(14, Math.min(window.innerWidth - 14, r.right - 2)) + "px";
      btn.style.top = Math.max(14, Math.min(window.innerHeight - 14, r.top + 2)) + "px";
      btn.addEventListener("click", (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        post({ source: BRIDGE, type: "pin-click", id: pin.id });
      });
      pinLayer.appendChild(btn);
    }
  };

  let raf = 0;
  const schedulePins = () => {
    if (raf) return;
    raf = requestAnimationFrame(() => {
      raf = 0;
      renderPins();
      if (active && hovered) showBox(hovered, false);
    });
  };

  const onPointerMove = (ev) => {
    if (!active) return;
    if (ev.pointerType === "touch") {
      if (touchStart) {
        const dx = ev.clientX - touchStart.x;
        const dy = ev.clientY - touchStart.y;
        if (dx * dx + dy * dy > 64) touchStart = null;
      }
      return;
    }
    const el = elementAt(ev.clientX, ev.clientY);
    hovered = el;
    showBox(el, false);
  };

  const onPointerDown = (ev) => {
    if (!active) return;
    if (ev.pointerType === "touch") {
      touchStart = { x: ev.clientX, y: ev.clientY, time: Date.now() };
    }
  };

  const pick = (el) => {
    if (!el) return;
    hovered = el;
    showBox(el, true);
    post({ source: BRIDGE, type: "picked", target: describe(el) });
  };

  const onPointerUp = (ev) => {
    if (!active || ev.pointerType !== "touch") return;
    const start = touchStart;
    touchStart = null;
    if (!start || Date.now() - start.time > 600) return;
    const dx = ev.clientX - start.x;
    const dy = ev.clientY - start.y;
    if (dx * dx + dy * dy > 64) return;
    const el = elementAt(ev.clientX, ev.clientY);
    if (!el) return;
    suppressClickUntil = Date.now() + 500;
    ev.preventDefault();
    ev.stopPropagation();
    pick(el);
  };

  const onClick = (ev) => {
    if (!active && Date.now() > suppressClickUntil) return;
    if (ev.target && (ev.target === root || root.contains(ev.target))) return;
    ev.preventDefault();
    ev.stopPropagation();
    ev.stopImmediatePropagation();
    if (!active || Date.now() <= suppressClickUntil) return;
    pick(elementAt(ev.clientX, ev.clientY));
  };

  const onKeyDown = (ev) => {
    if (active && ev.key === "Escape") {
      ev.preventDefault();
      post({ source: BRIDGE, type: "escape" });
    }
  };

  const setActive = (next) => {
    active = Boolean(next);
    if (document.documentElement) {
      document.documentElement.style.cursor = active ? "crosshair" : "";
    }
    if (!active) {
      hideBox();
      touchStart = null;
    }
    renderPins();
  };

  window.addEventListener("pointermove", onPointerMove, true);
  window.addEventListener("pointerdown", onPointerDown, true);
  window.addEventListener("pointerup", onPointerUp, true);
  window.addEventListener("click", onClick, true);
  window.addEventListener("keydown", onKeyDown, true);
  window.addEventListener("scroll", schedulePins, true);
  window.addEventListener("resize", schedulePins);
  window.addEventListener("popstate", () => {
    emitReady();
    schedulePins();
  });
  window.addEventListener("hashchange", () => {
    emitReady();
    schedulePins();
  });

  const wrapHistory = (method) => {
    const orig = history[method];
    if (typeof orig !== "function") return;
    history[method] = function () {
      const result = orig.apply(this, arguments);
      emitReady();
      schedulePins();
      return result;
    };
  };
  wrapHistory("pushState");
  wrapHistory("replaceState");

  window.addEventListener("message", (ev) => {
    if (ev.source !== window.parent) return;
    const data = ev.data;
    if (!data || typeof data !== "object" || data.source !== HOST) return;
    parentOrigin = ev.origin;
    if (data.type === "ping") {
      emitReady();
      renderPins();
    } else if (data.type === "set-mode") {
      setActive(data.active);
      emitReady();
    } else if (data.type === "set-pins" && Array.isArray(data.pins)) {
      pins = data.pins;
      renderPins();
    } else if (data.type === "focus-pin" && typeof data.selector === "string") {
      try {
        const el = document.querySelector(data.selector);
        if (el) {
          el.scrollIntoView({ behavior: "smooth", block: "center" });
          showBox(el, true);
          setTimeout(() => {
            if (!active) hideBox();
          }, 1400);
        }
      } catch {}
    }
  });
})();`;

export const ANNOTATE_BRIDGE_TAG = `<script data-raiden-annotate="1">${BRIDGE_SOURCE}</script>`;

const isHtml = (response: Response) => {
  if (response.status < 200 || response.status >= 300 || response.status === 204) {
    return false;
  }

  const contentType = response.headers.get("Content-Type")?.toLowerCase() ?? "";

  if (!contentType.includes("text/html")) {
    return false;
  }

  return response.headers.get("Content-Encoding") === null;
};

export const withAnnotateBridge = (response: Response) => {
  if (!isHtml(response)) {
    return response;
  }

  return new HTMLRewriter()
    .onDocument({
      end(end) {
        end.append(ANNOTATE_BRIDGE_TAG, { html: true });
      },
    })
    .transform(response);
};
