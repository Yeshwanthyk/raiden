import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { Schema } from "effect";

const root = join(import.meta.dirname, "..");
const dir = "vendor/effect";
const versionDocs = ["AGENTS.md"];

const Manifest = Schema.fromJsonString(
  Schema.Struct({
    name: Schema.optional(Schema.String),
    version: Schema.optional(Schema.String),
    dependencies: Schema.optional(Schema.Record(Schema.String, Schema.String)),
    devDependencies: Schema.optional(Schema.Record(Schema.String, Schema.String)),
  }),
);

const readManifest = (path: string) =>
  Schema.decodeUnknownSync(Manifest)(readFileSync(path, "utf8"));

const git = (args: ReadonlyArray<string>) =>
  execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();

const packageDirs: (path: string) => ReadonlyArray<string> = (path) =>
  readdirSync(path, { withFileTypes: true }).flatMap((entry) => {
    if (!entry.isDirectory() || entry.name === "node_modules" || entry.name.startsWith(".")) {
      return [];
    }

    const child = join(path, entry.name);

    return [...(existsSync(join(child, "package.json")) ? [child] : []), ...packageDirs(child)];
  });

const problems: Array<string> = [];
const own = readManifest(join(root, "package.json"));
const declared = new Map(Object.entries({ ...own.dependencies, ...own.devDependencies }));
const packages = join(root, dir, "packages");

if (existsSync(packages)) {
  const recorded = git(["ls-files", "--stage", "--", dir]).split(/\s+/)[1];
  const checkedOut = git(["-C", dir, "rev-parse", "HEAD"]);

  if (recorded !== checkedOut) {
    problems.push(
      `${dir} is checked out at ${checkedOut}, but the repository records ${recorded ?? "nothing"}: run git submodule update ${dir}`,
    );
  }

  const published = new Map<string, string>();

  for (const path of packageDirs(packages)) {
    const manifest = readManifest(join(path, "package.json"));

    if (manifest.name !== undefined && manifest.version !== undefined) {
      published.set(manifest.name, manifest.version);
    }
  }

  const version = declared.get("effect");

  if (version === undefined) {
    problems.push("package.json should depend on effect");
  } else {
    if (!git(["-C", dir, "tag", "--points-at", "HEAD"]).split("\n").includes(`effect@${version}`)) {
      problems.push(
        `${dir} is not at the tag effect@${version}: run git -C ${dir} fetch --depth 1 origin tag effect@${version} and check it out`,
      );
    }

    for (const doc of versionDocs) {
      if (!readFileSync(join(root, doc), "utf8").includes(`Effect \`${version}\``)) {
        problems.push(`${doc} should name Effect \`${version}\``);
      }
    }
  }

  for (const [name, wanted] of declared) {
    if (name !== "effect" && !name.startsWith("@effect/")) {
      continue;
    }

    const inVendor = published.get(name);

    if (inVendor === undefined) {
      problems.push(`${name} is in package.json but ${dir} does not publish it`);
      continue;
    }

    if (inVendor !== wanted) {
      problems.push(`${name}: package.json has ${wanted}, ${dir} has ${inVendor}`);
    }

    const installedPath = join(root, "node_modules", name, "package.json");
    const installed = existsSync(installedPath) ? readManifest(installedPath).version : undefined;

    if (installed !== wanted) {
      problems.push(
        `${name}: package.json has ${wanted}, node_modules has ${installed ?? "nothing"}: run pnpm install`,
      );
    }
  }
} else {
  problems.push(`${dir} is empty: run git submodule update --init ${dir}`);
}

if (problems.length > 0) {
  console.error(`vendor/effect does not match the installed Effect:\n- ${problems.join("\n- ")}`);
  process.exitCode = 1;
}
