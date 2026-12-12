// The library as a host installs it: `npm i github:RascalTwo/ingrain` packs the repo by `files` and runs no build.
import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readdir, readFile, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, expect, test } from "vitest";

const root = new URL("..", import.meta.url).pathname;
const scratch = await mkdtemp(join(tmpdir(), "ingrain-package-"));
afterAll(() => rm(scratch, { recursive: true, force: true }));

const run = (cmd: string, args: string[], cwd = root) => {
  const r = spawnSync(cmd, args, { cwd, encoding: "utf8" });
  expect(r.status, r.stdout + r.stderr).toBe(0);
  return r.stdout;
};

async function files(dir: string): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  for (const entry of await readdir(dir, { recursive: true, withFileTypes: true })) {
    // source maps name their sources relative to the output folder, so they differ for a scratch folder
    if (!entry.isFile() || entry.name.endsWith(".map")) continue;
    const path = join(entry.parentPath, entry.name);
    out[path.slice(dir.length)] = await readFile(path, "utf8");
  }
  return out;
}

test("the committed dist/ is what `npm run compile` builds from src/", async () => {
  // GIVEN the committed dist/, which git installs ship as they are (no build step runs on install)
  const fresh = join(scratch, "dist");
  // WHEN the library is compiled again into an empty folder
  run("npx", ["tsc", "-p", "tsconfig.build.json", "--outDir", fresh]);
  // THEN every file matches; otherwise run `npm run compile` and commit dist/
  expect(await files(join(root, "dist")), "dist/ is stale: run `npm run compile`").toEqual(
    await files(fresh),
  );
});

test("a packed copy imports in plain Node and schedules toward a goal", async () => {
  // GIVEN the package as npm packs it, installed beside its one runtime dependency
  const manifest = JSON.parse(await readFile(join(root, "package.json"), "utf8")) as {
    scripts: Record<string, string>;
  };
  // npm builds a git dependency (installing its devDependencies) when it has any of these scripts
  for (const s of ["build", "prepare", "prepack", "preinstall", "install", "postinstall"])
    expect(manifest.scripts, `"${s}" makes git installs build`).not.toHaveProperty(s);
  const [packed] = JSON.parse(
    run("npm", ["pack", "--json", "--pack-destination", scratch, "--ignore-scripts"]),
  ) as { filename: string }[];
  const modules = join(scratch, "host", "node_modules");
  await mkdir(join(modules, "@rascaltwo", "ingrain"), { recursive: true });
  run("tar", [
    "-xzf",
    join(scratch, packed!.filename),
    "-C",
    join(modules, "@rascaltwo", "ingrain"),
    "--strip-components=1",
  ]);
  await symlink(join(root, "node_modules", "ts-fsrs"), join(modules, "ts-fsrs"));
  // WHEN a host script imports it by name and reviews an item a day before its goal
  const out = run(
    "node",
    [
      "--input-type=module",
      "-e",
      `import { Schedule, Rating } from "@rascaltwo/ingrain";
       const by = Date.now() + 86_400_000;
       const s = new Schedule({ goal: { retention: 0.95, by } });
       let saved = null;
       s.addEventListener("change", () => (saved = JSON.stringify(s.log)));
       s.review("skill:agents", Rating.Easy);
       console.log(JSON.stringify({ saved: JSON.parse(saved).length, beforeGoal: +s.states().get("skill:agents").due <= by }));`,
    ],
    join(scratch, "host"),
  );
  // THEN the change event handed it the log to save, and nothing is scheduled past the goal
  expect(JSON.parse(out)).toEqual({ saved: 1, beforeGoal: true });
  // and the element ships too
  expect(
    Object.keys(await files(join(modules, "@rascaltwo", "ingrain", "dist", "element"))),
  ).toContain("/index.js");
});
