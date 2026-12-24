import { mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

const modified = (path: string) => statSync(path, { throwIfNoEntry: false })?.mtimeMs ?? 0;

const stamp = (path: string) => `${modified(path)}\t${path}`;

const replace = (path: string, text: string) => {
  const draft = `${path}.${process.pid}`;
  writeFileSync(draft, text);
  renameSync(draft, path);
};

const isFresh = (root: string, manifest: string) => {
  try {
    const [builtFor, ...stamps] = readFileSync(manifest, "utf8").split("\n");

    return (
      builtFor === root &&
      stamps.length > 0 &&
      stamps.every((line) => line === stamp(line.slice(line.indexOf("\t") + 1)))
    );
  } catch {
    return false;
  }
};

const build = async (root: string, entry: string) => {
  const { rolldown } = await import("rolldown");

  const compiler = await rolldown({
    input: join(root, entry),
    cwd: root,
    platform: "node",
    logLevel: "silent",
    plugins: [
      {
        name: "source-dirname",
        transform: (code, id) =>
          id.includes("node_modules") || !code.includes("import.meta.dirname")
            ? null
            : code.replaceAll("import.meta.dirname", JSON.stringify(dirname(id))),
      },
    ],
  });

  const { output } = await compiler.generate({ format: "esm", codeSplitting: false });

  await compiler.close();

  return output[0];
};

export const bundle = async (root: string, entry: string, folder: string) => {
  const file = join(folder, "raiden.mjs");
  const manifest = join(folder, "manifest");

  if (isFresh(root, manifest)) {
    return file;
  }

  const started = Date.now();
  const { code, moduleIds } = await build(root, entry);

  const inputs = [
    ...moduleIds.filter((id) => id.startsWith(root) && !id.includes("node_modules")),
    import.meta.filename,
    join(root, "pnpm-lock.yaml"),
    join(root, "node_modules", ".modules.yaml"),
  ];

  mkdirSync(folder, { recursive: true });
  replace(file, code);

  const editedDuringBuild = inputs.some((path) => modified(path) >= started);

  if (!editedDuringBuild) {
    replace(manifest, [root, ...inputs.map(stamp)].join("\n"));
  }

  return file;
};
