import { connect } from "cloudflare:sockets";
import { Option, Schema } from "effect";
import { fetchRoutes } from "unkernel/web";
import type { NetBackend, NetConnection, NetConnectionEvents } from "unkernel/web";

const FETCH_ROUTES = {
  "dl-cdn.alpinelinux.org": "https://dl-cdn.alpinelinux.org",
  "deb.debian.org": "https://deb.debian.org",
  "security.debian.org": "https://security.debian.org",
  "example.com": "https://example.com",
} as const;

const IPV4 = /^\d{1,3}(?:\.\d{1,3}){3}$/u;

const DnsResponse = Schema.Struct({
  Status: Schema.Number,
  Answer: Schema.optional(
    Schema.Array(
      Schema.Struct({
        type: Schema.Number,
        data: Schema.String,
      }),
    ),
  ),
});

const dnsOf = Schema.decodeUnknownOption(Schema.fromJsonString(DnsResponse));

const bytesOf = Schema.decodeUnknownOption(Schema.instanceOf(Uint8Array));

const notFound = (name: string) =>
  Object.assign(new Error(`ENOTFOUND ${name}`), { code: "ENOTFOUND" });

export const workersNetBackend = () => {
  const active = new Set<() => void>();

  const backend = {
    lookup: async (name: string) => {
      if (IPV4.test(name)) {
        return [name];
      }

      const response = await fetch(
        `https://cloudflare-dns.com/dns-query?name=${encodeURIComponent(name)}&type=A`,
        { headers: { accept: "application/dns-json" } },
      );

      if (!response.ok) {
        throw new Error(`DNS lookup failed (${response.status}).`);
      }

      const parsed = dnsOf(await response.text());

      if (Option.isNone(parsed)) {
        throw new Error("DNS response unreadable.");
      }

      if (parsed.value.Status === 3) {
        throw notFound(name);
      }

      const addresses = (parsed.value.Answer ?? [])
        .filter((answer) => answer.type === 1 && IPV4.test(answer.data))
        .map((answer) => answer.data);

      if (addresses.length === 0) {
        throw notFound(name);
      }

      return addresses;
    },
    connect: (addr: { host: string; port: number }, ev: NetConnectionEvents) => {
      const socket = connect({ hostname: addr.host, port: addr.port }, { allowHalfOpen: true });

      const writer = socket.writable.getWriter();

      const reader = socket.readable.getReader();

      let closed = false;

      let paused = false;

      let wakeRead: (() => void) | undefined;

      let bufferedBytes = 0;

      const finish = (error: Error | null) => {
        if (closed) {
          return;
        }

        closed = true;
        active.delete(destroy);
        wakeRead?.();
        wakeRead = undefined;
        ev.onClose(error);
      };

      const destroy = () => {
        if (closed) {
          return;
        }

        closed = true;
        active.delete(destroy);
        wakeRead?.();
        wakeRead = undefined;
        void reader.cancel().catch(() => undefined);
        void writer.abort().catch(() => undefined);
        void socket.close().catch(() => undefined);
      };

      active.add(destroy);

      void (async () => {
        try {
          await socket.opened;

          if (!closed) {
            ev.onConnect();
          }
        } catch (error) {
          finish(error instanceof Error ? error : new Error(String(error)));
        }
      })();

      void (async () => {
        try {
          await socket.closed;
          finish(null);
        } catch (error) {
          finish(error instanceof Error ? error : new Error(String(error)));
        }
      })();

      void (async () => {
        try {
          for (;;) {
            if (closed) {
              break;
            }

            if (paused) {
              await new Promise<void>((resolve) => {
                wakeRead = resolve;
              });

              continue;
            }

            const chunk = await reader.read();

            if (closed) {
              break;
            }

            if (chunk.done) {
              ev.onEnd();
              break;
            }

            const bytes = bytesOf(chunk.value);

            if (Option.isSome(bytes) && bytes.value.byteLength > 0) {
              ev.onData(bytes.value);
            }
          }
        } catch (error) {
          finish(error instanceof Error ? error : new Error(String(error)));
        }
      })();

      return {
        get buffered() {
          return bufferedBytes;
        },
        write: (data: Uint8Array) => {
          if (closed) {
            return;
          }

          const copy = data.slice();

          bufferedBytes += copy.byteLength;
          void (async () => {
            try {
              await writer.write(copy);
              bufferedBytes = Math.max(0, bufferedBytes - copy.byteLength);

              if (!closed) {
                ev.onDrain();
              }
            } catch (error) {
              bufferedBytes = Math.max(0, bufferedBytes - copy.byteLength);
              finish(error instanceof Error ? error : new Error(String(error)));
            }
          })();
        },
        end: () => {
          if (!closed) {
            void writer.close().catch(() => undefined);
          }
        },
        destroy,
        pause: () => {
          paused = true;
        },
        resume: () => {
          paused = false;
          wakeRead?.();
          wakeRead = undefined;
        },
      } satisfies NetConnection;
    },
    close: () => {
      for (const drop of active) {
        drop();
      }
    },
  } satisfies NetBackend;

  return fetchRoutes(backend, FETCH_ROUTES);
};
