import { createHash } from "node:crypto";
import {
  chmodSync,
  createReadStream,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { pipeline } from "node:stream/promises";

const [op, path, ...rest] = process.argv.slice(1);

const HIDDEN = new Set([".git", "node_modules", ".pnpm-store"]);

const LARGEST = 4 * 1024 * 1024;

const LINE = 2000;

const answer = (value) => process.stdout.write(JSON.stringify(value));

const number = (text, otherwise) => (text === "" ? otherwise : Number(text));

const statOf = (at) => ({
  size: at.size,
  mtime: at.mtimeMs,
  mode: at.mode & 0o7777,
  isFile: at.isFile(),
  isDirectory: at.isDirectory(),
  isSymbolicLink: at.isSymbolicLink(),
});

const children = (dir) =>
  readdirSync(dir, { withFileTypes: true }).sort((left, right) =>
    Buffer.compare(Buffer.from(left.name), Buffer.from(right.name)),
  );

const within = (pattern, open) => {
  const parts = [];
  let depth = 0;
  let start = open + 1;

  for (let at = open + 1; at < pattern.length; at += 1) {
    if (pattern[at] === "{") {
      depth += 1;
    } else if (pattern[at] === "}" && depth > 0) {
      depth -= 1;
    } else if (pattern[at] === "}") {
      parts.push(pattern.slice(start, at));

      return { parts, end: at };
    } else if (pattern[at] === "," && depth === 0) {
      parts.push(pattern.slice(start, at));
      start = at + 1;
    }
  }

  return { parts: [], end: open };
};

const sourceOf = (pattern) => {
  let source = "";
  let at = 0;

  while (at < pattern.length) {
    const braces = pattern[at] === "{" ? within(pattern, at) : { parts: [], end: at };

    if (braces.parts.length > 1) {
      source += `(?:${braces.parts.map(sourceOf).join("|")})`;
      at = braces.end + 1;
    } else if (pattern.startsWith("**/", at)) {
      source += "(?:.*/)?";
      at += 3;
    } else if (pattern.startsWith("**", at)) {
      source += ".*";
      at += 2;
    } else if (pattern[at] === "*") {
      source += "[^/]*";
      at += 1;
    } else if (pattern[at] === "?") {
      source += "[^/]";
      at += 1;
    } else {
      source += pattern[at].replace(/[$()*+.?[\\\]^{|}]/u, String.raw`\$&`);
      at += 1;
    }
  }

  return source;
};

const glob = (pattern) => new RegExp(`^${sourceOf(pattern)}$`, "u");

const walk = function* (dir, excluded, prefix = "") {
  for (const entry of children(dir)) {
    const relative = `${prefix}${entry.name}`;

    if (!HIDDEN.has(entry.name) && !excluded.some((each) => each.test(relative))) {
      if (entry.isDirectory()) {
        yield { relative, type: "dir" };
        yield* walk(join(dir, entry.name), excluded, `${relative}/`);
      } else {
        yield { relative, type: "file" };
      }
    }
  }
};

const excluding = (patterns) =>
  patterns.flatMap((pattern) =>
    pattern.endsWith("/**") ? [glob(pattern), glob(pattern.slice(0, -3))] : [glob(pattern)],
  );

const page = function* (found, offset, limit) {
  let seen = 0;

  for (const each of found) {
    if (seen >= offset + limit) {
      return;
    }

    if (seen >= offset) {
      yield each;
    }

    seen += 1;
  }
};

const textIn = (file) => {
  try {
    const at = statSync(file);

    if (!at.isFile() || at.size > LARGEST) {
      return undefined;
    }

    const bytes = readFileSync(file);

    return bytes.subarray(0, 8192).includes(0) ? undefined : bytes.toString("utf8");
  } catch {
    return undefined;
  }
};

const clip = (text) => (text.length > LINE ? `${text.slice(0, LINE)}…` : text);

const matches = function* (files, regex, context) {
  for (const { relative, file } of files) {
    const text = textIn(file);

    if (text !== undefined && regex.test(text)) {
      const lines = text.split("\n").map((line) => line.replace(/\r$/u, ""));
      const hits = new Set(lines.keys().filter((index) => regex.test(lines[index])));

      for (const index of hits) {
        const found = { path: relative, line: index + 1, text: clip(lines[index]) };

        if (context > 0) {
          const from = Math.max(0, index - context);

          found.context = lines.slice(from, index + context + 1).map((line, offset) => ({
            line: from + offset + 1,
            text: clip(line),
            isMatch: hits.has(from + offset),
          }));
        }

        yield found;
      }
    }
  }
};

const searched = function* (include, excluded) {
  if (!statSync(path).isDirectory()) {
    yield { relative: "", file: path };

    return;
  }

  const wanted = include === "" ? undefined : glob(include);

  for (const { relative, type } of walk(path, excluded)) {
    if (type === "file" && (wanted === undefined || wanted.test(relative))) {
      yield { relative, file: join(path, relative) };
    }
  }
};

const stdin = async () => {
  const chunks = [];

  for await (const chunk of process.stdin) {
    chunks.push(chunk);
  }

  return Buffer.concat(chunks);
};

const land = (bytes) => {
  let at = 0;
  let count = 0;

  while (at < bytes.length) {
    const end = bytes.indexOf(10, at);
    const [kind, name, mode, size] = bytes.toString("utf8", at, end).split(" ");

    if (kind === "done") {
      return count;
    }

    const target = join(path, decodeURIComponent(name));

    at = end + 1;
    mkdirSync(dirname(target), { recursive: true });

    if (kind === "file") {
      writeFileSync(target, bytes.subarray(at, at + Number(size)));
      chmodSync(target, Number(mode));
      at += Number(size);
    } else if (kind === "link") {
      rmSync(target, { recursive: true, force: true });
      symlinkSync(decodeURIComponent(mode), target);
    } else {
      rmSync(target, { recursive: true, force: true });
    }

    count += 1;
  }

  throw new Error("The files did not all arrive.");
};

const run = {
  stat: () => answer(statOf(statSync(path))),
  lstat: () => answer(statOf(lstatSync(path))),
  read: async () => {
    const [offset, length] = rest;
    const start = number(offset, 0);
    const end = length === "" ? Infinity : start + Number(length) - 1;

    if (statSync(path).isDirectory()) {
      throw Object.assign(new Error(`EISDIR: ${path} is a directory`), { code: "EISDIR" });
    }

    if (end >= start) {
      await pipeline(createReadStream(path, { start, end }), process.stdout);
    }
  },
  write: async () => {
    const [size, mode] = rest;
    const bytes = await stdin();

    if (bytes.length !== Number(size)) {
      throw new Error(`Only ${bytes.length} of ${size} bytes arrived for ${path}.`);
    }

    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, bytes);

    if (mode !== "") {
      chmodSync(path, Number(mode));
    }
  },
  mkdir: () => {
    mkdirSync(path, { recursive: rest[0] === "1" });
  },
  rm: () => {
    const [recursive, force] = rest;

    if (force !== "1" && recursive !== "1" && lstatSync(path).isDirectory()) {
      throw Object.assign(new Error(`EISDIR: ${path} is a directory`), { code: "EISDIR" });
    }

    rmSync(path, { recursive: recursive === "1", force: force === "1" });
  },
  find: () => {
    const [pattern, offset, limit, ...exclude] = rest;
    const wanted = pattern === "" ? undefined : glob(pattern);

    const found = function* () {
      for (const { relative, type } of walk(path, excluding(exclude))) {
        if (wanted === undefined || wanted.test(relative)) {
          yield { path: relative, type };
        }
      }
    };

    answer([...page(found(), number(offset, 0), number(limit, Infinity))]);
  },
  grep: () => {
    const [query, regex, ignoreCase, context, include, offset, limit, ...exclude] = rest;

    const source =
      regex === "1" ? query : query.replaceAll(/[$()*+.?[\\\]^{|}]/gu, String.raw`\$&`);

    const wanted = new RegExp(source, ignoreCase === "1" ? "imu" : "mu");
    const found = matches(searched(include, excluding(exclude)), wanted, number(context, 0));

    answer([...page(found, number(offset, 0), number(limit, Infinity))]);
  },
  readdir: () => {
    const [offset, limit] = rest;

    answer(
      [...page(children(path), number(offset, 0), number(limit, Infinity))].map((entry) => ({
        name: entry.name,
        ...statOf(lstatSync(join(path, entry.name))),
      })),
    );
  },
  list: () => {
    answer(
      [...walk(path, [])].flatMap(({ relative, type }) => {
        const at = lstatSync(join(path, relative));

        return type === "file" && at.isFile()
          ? [
              {
                path: relative,
                mode: at.mode & 0o777,
                hash: createHash("sha256")
                  .update(readFileSync(join(path, relative)))
                  .digest("hex"),
              },
            ]
          : [];
      }),
    );
  },
  apply: async () => {
    const [only] = rest;
    const bytes = await stdin();

    if (!bytes.toString("latin1", Math.max(0, bytes.length - 5)).endsWith("done\n")) {
      throw new Error("The files did not all arrive.");
    }

    if (only === "1") {
      for (const entry of readdirSync(path)) {
        if (entry !== ".git") {
          rmSync(join(path, entry), { recursive: true, force: true });
        }
      }
    }

    answer({ count: land(bytes) });
  },
};

try {
  await run[op]();
} catch (error) {
  process.stderr.write(JSON.stringify({ code: error.code ?? "EIO", message: error.message }));
  process.exitCode = 9;
}
