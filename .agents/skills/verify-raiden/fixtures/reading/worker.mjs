const entries = Array.from({ length: 48 }, (_, index) => {
  const id = index + 1;
  const role = id % 2 ? "user" : "assistant";
  const turn = Math.ceil(id / 2);
  return {
    id,
    kind: `pi.${role}`,
    model: [
      {
        role,
        content:
          role === "user" ? `Question ${turn}` : `Answer ${turn}\n\nDetails for question ${turn}.`,
      },
    ],
  };
});
export default {
  fetch(request) {
    const { pathname } = new URL(request.url);
    if (request.headers.get("Upgrade") === "websocket") {
      const [client, server] = Object.values(new WebSocketPair());
      server.accept();
      if (pathname === "/api/sessions/reading-gap/live") {
        for (const [rev, before, window] of [
          [1, 0, entries.slice(0, 2)],
          [2, 44, entries.slice(44)],
        ])
          server.send(
            JSON.stringify({
              _tag: "snapshot",
              rev,
              view: { ...(before ? { before } : {}), entries: window, docs: {} },
            }),
          );
      }
      if (pathname === "/api/sessions/reading/live")
        server.send(
          JSON.stringify({
            _tag: "snapshot",
            rev: 1,
            view: { before: 16, docs: {}, entries: entries.slice(16) },
          }),
        );
      return new Response(null, { status: 101, webSocket: client });
    }
    if (pathname === "/api/sessions/reading-gap/history")
      return Response.json({ items: entries.slice(2, 44) });
    if (pathname === "/api/sessions/reading/history")
      return Response.json({ items: entries.slice(0, 16).reverse() });
    return Response.json([]);
  },
};
