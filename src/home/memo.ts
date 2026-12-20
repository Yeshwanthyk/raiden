import { Schema } from "effect";
import { sha256 } from "../core/sha256.ts";
import { waitForContainer } from "../providers/readiness.ts";
import type { ServiceContainer } from "../providers/readiness.ts";

export const MEMO_BOX = "internal:optmem-v1";

export const MEMO_URL =
  "https://raw.githubusercontent.com/VictorTaelin/OptMem/1fb164cf39028047781f72ac3bb1e5a691c1dcb0/memo";

const DIGEST = "3dc120d01be3115ef6267eab4103e7909fc830d6227b549f20991ba999ee9ffb";

const PORT = 8789;

export const Tree = Schema.Record(
  Schema.String.check(Schema.isPattern(/^\d{1,4}$/u)),
  Schema.String,
);

export type MemoRequest = {
  readonly notes: ReadonlyArray<{ readonly date: string; readonly text: string }>;
  readonly log: string | null;
  readonly tree: typeof Tree.Type;
  readonly argv: ReadonlyArray<string>;
};

export const MemoResult = Schema.Struct({
  output: Schema.String,
  log: Schema.String,
  tree: Tree,
  ok: Schema.Boolean,
});

export const MEMO_SERVER = String.raw`
import hashlib, json, re, subprocess, sys, tempfile
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path

def execute(job, root):
    source = job['source'].encode('utf8')
    if hashlib.sha256(source).hexdigest() != '${DIGEST}':
        raise ValueError()
    script = root / 'memo'
    script.write_bytes(source)
    memory = root / 'memory'
    tree = memory / 'TREE'
    def run(*args):
        return subprocess.run([sys.executable, '-I', str(script), *args],
            env={'MEMORY_DIR': str(memory), 'HOME': str(root)}, cwd=root,
            capture_output=True, encoding='utf8', timeout=5)
    run('init').check_returncode()
    raw = memory / 'LOG.txt'
    if job['log'] is not None:
        raw.write_bytes(job['log'].encode('utf8'))
    elif job['notes']:
        log = root / 'active'
        log.write_text(''.join(n['date']+' '+n['text']+'\n' for n in job['notes']), encoding='utf8')
        run('import', str(log)).check_returncode()
    for name, data in job['tree'].items():
        if not re.fullmatch('[0-9]{1,4}', name):
            raise ValueError()
        (tree / name).write_text(data, encoding='utf8')
    cmd, *args = job['argv']
    if cmd not in ('wake','note','nap','recall','zoom'):
        raise ValueError()
    if cmd == 'recall':
        args = [re.escape(args[0])]
    result = run(cmd, *args)
    return dict(log=raw.read_bytes().decode('utf8'), output=result.stdout or result.stderr, ok=result.returncode == 0,
        tree={p.name:p.read_text(encoding='utf8') for p in tree.iterdir()})

class Handler(BaseHTTPRequestHandler):
    def log_message(self, *args): pass
    def do_GET(self):
        self.send_response(200)
        self.end_headers()
    def do_POST(self):
        try:
            job = json.loads(self.rfile.read(int(self.headers['content-length'])))
            with tempfile.TemporaryDirectory() as folder:
                reply = json.dumps(execute(job, Path(folder))).encode()
            self.send_response(200)
            self.end_headers()
            self.wfile.write(reply)
        except Exception:
            self.send_error(500)
HTTPServer(('0.0.0.0', ${PORT}), Handler).serve_forever()
`;

let verified: string | undefined;

const sourceOf = async () => {
  if (verified !== undefined) {
    return verified;
  }

  const response = await fetch(MEMO_URL, {
    redirect: "manual",
    signal: AbortSignal.timeout(10_000),
  });

  if (!response.ok) {
    throw new Error("Pinned OptMem source unavailable.");
  }

  const source = await response.text();

  if ((await sha256(source)) !== DIGEST) {
    throw new Error("OptMem source verification failed.");
  }

  verified = source;

  return source;
};

export const runMemo = async (container: ServiceContainer, job: MemoRequest) => {
  const image = container.images["app"];

  if (image === undefined) {
    throw new Error("Missing OptMem runner image.");
  }

  if (!container.running) {
    container.start({
      image,
      enableInternet: false,
      entrypoint: ["python3", "-I", "-c", MEMO_SERVER],
    });
  }

  await container.setInactivityTimeout(60_000);
  const port = container.getTcpPort(PORT);

  if (!(await waitForContainer(port, "http://memo/health", 30_000, { retryNonErrors: true }))) {
    throw new Error("OptMem runner unavailable.");
  }

  return invokeMemo(port, job);
};

export const invokeMemo = async (port: Pick<Fetcher, "fetch">, job: MemoRequest) => {
  const response = await port.fetch("http://memo/run", {
    method: "POST",
    body: JSON.stringify({ ...job, source: await sourceOf() }),
    signal: AbortSignal.timeout(20_000),
  });

  if (!response.ok) {
    throw new Error("OptMem execution failed.");
  }

  return Schema.decodeUnknownSync(Schema.fromJsonString(MemoResult))(await response.text());
};
