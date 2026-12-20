import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { createRequire } from "node:module";
import {
  cp,
  mkdir,
  readFile,
  readdir,
  realpath,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import path from "node:path";
import { spawnSync } from "node:child_process";

import { build } from "esbuild";

import { buildMacOSNotifierBundle } from "./build-macos-notifier.mjs";
import { materializeTracedPackages } from "./runtime-traced-packages.mjs";
import { brandStandaloneServer } from "./runtime-server-branding.mjs";
import { optimizeRuntime } from "./optimize-runtime.mjs";

const projectDirectory = process.cwd();
const releasePackageJson = JSON.parse(
  await readFile(
    path.join(projectDirectory, "packages", "cli", "package.json"),
    "utf8"
  )
);
const target = process.env.SWITCHY_TARGET
  ?? `${process.platform}-${process.arch}`;
const expectedTarget = `${process.platform}-${process.arch}`;
if (target !== expectedTarget) {
  throw new Error(
    `Runtime target ${target} must be built on matching host ${expectedTarget}`
  );
}

const standaloneDirectory = path.join(
  projectDirectory,
  ".next",
  "standalone"
);
const standaloneStats = await stat(standaloneDirectory).catch(() => null);
if (!standaloneStats?.isDirectory()) {
  throw new Error("Run pnpm build before packaging the standalone runtime");
}

const serverCandidates = [
  path.join(standaloneDirectory, "server.js"),
  path.join(standaloneDirectory, path.basename(projectDirectory), "server.js"),
];
const serverPath = await Promise.all(
  serverCandidates.map(async (candidate) => ({
    candidate,
    exists: (await stat(candidate).catch(() => null))?.isFile() ?? false,
  }))
).then((candidates) => candidates.find(({ exists }) => exists)?.candidate);
if (!serverPath) {
  throw new Error("Unable to locate server.js in the standalone build");
}

const standaloneAppDirectory = path.dirname(serverPath);
const releaseAssetsDirectory = path.join(
  projectDirectory,
  "dist",
  "release-assets"
);
const runtimeDirectory = path.join(
  projectDirectory,
  "dist",
  "runtime",
  target
);
await rm(runtimeDirectory, { recursive: true, force: true });
await mkdir(runtimeDirectory, { recursive: true, mode: 0o700 });
await mkdir(releaseAssetsDirectory, { recursive: true });
for (const entry of ["server.js", "package.json", ".next"]) {
  const source = path.join(standaloneAppDirectory, entry);
  if (!(await stat(source).catch(() => null))) {
    throw new Error(`Standalone runtime is missing ${entry}`);
  }
  await cp(source, path.join(runtimeDirectory, entry), {
    recursive: true,
    verbatimSymlinks: true,
    filter: (candidate) => entry !== ".next" || candidate !== path.join(source, "node_modules"),
  });
}
const runtimeServerPath = path.join(runtimeDirectory, "server.js");
await writeFile(
  runtimeServerPath,
  brandStandaloneServer(await readFile(runtimeServerPath, "utf8"))
);
await cp(
  path.join(standaloneDirectory, "node_modules"),
  path.join(runtimeDirectory, "node_modules"),
  { recursive: true, verbatimSymlinks: true }
);
const projectPlaywrightSource = await realpath(
  path.join(projectDirectory, "node_modules", "playwright")
);
const projectBetterSqliteSource = await realpath(
  path.join(projectDirectory, "node_modules", "better-sqlite3")
);
const preferredPackageSources = new Map([
  ["better-sqlite3", projectBetterSqliteSource],
  ["playwright", projectPlaywrightSource],
  [
    "playwright-core",
    await realpath(
      path.join(path.dirname(projectPlaywrightSource), "playwright-core")
    ),
  ],
]);

async function packageEntries(nodeModulesDirectory) {
  const packages = [];
  for (const entry of await readdir(nodeModulesDirectory, {
    withFileTypes: true,
  })) {
    if (entry.name.startsWith(".")) continue;
    if (!entry.name.startsWith("@")) {
      packages.push(entry.name);
      continue;
    }
    const scopeDirectory = path.join(nodeModulesDirectory, entry.name);
    for (const scopedEntry of await readdir(scopeDirectory, {
      withFileTypes: true,
    })) {
      packages.push(`${entry.name}/${scopedEntry.name}`);
    }
  }
  return packages;
}

async function resolvePackageDependency(packageDirectory, dependency) {
  const packageRequire = createRequire(
    path.join(packageDirectory, "package.json")
  );
  try {
    return path.dirname(packageRequire.resolve(`${dependency}/package.json`));
  } catch {
    let entryPoint;
    try {
      entryPoint = packageRequire.resolve(dependency);
    } catch {
      return null;
    }
    let candidate = path.dirname(entryPoint);
    while (true) {
      const definitionPath = path.join(candidate, "package.json");
      const definition = await readFile(definitionPath, "utf8")
        .then((value) => JSON.parse(value))
        .catch(() => null);
      if (definition?.name === dependency) return candidate;
      const parent = path.dirname(candidate);
      if (parent === candidate) return null;
      candidate = parent;
    }
  }
}

async function materializePackage(source, destination, ancestors = new Set()) {
  let resolvedSource = await realpath(source);
  let packageDefinition = JSON.parse(
    await readFile(path.join(resolvedSource, "package.json"), "utf8")
  );
  const preferredSource = preferredPackageSources.get(packageDefinition.name);
  if (preferredSource) {
    const projectDefinition = JSON.parse(
      await readFile(path.join(preferredSource, "package.json"), "utf8")
    );
    if (projectDefinition.version === packageDefinition.version) {
      resolvedSource = preferredSource;
      packageDefinition = projectDefinition;
    }
  }
  if (ancestors.has(resolvedSource)) return;

  await mkdir(path.dirname(destination), { recursive: true });
  await rm(destination, { recursive: true, force: true });
  await cp(resolvedSource, destination, {
    recursive: true,
    dereference: true,
  });

  const dependencies = new Set([
    ...Object.keys(packageDefinition.dependencies ?? {}),
    ...Object.keys(packageDefinition.optionalDependencies ?? {}),
    ...Object.keys(packageDefinition.peerDependencies ?? {}),
  ]);
  const nextAncestors = new Set(ancestors).add(resolvedSource);
  for (const dependency of dependencies) {
    const dependencySource = await resolvePackageDependency(
      resolvedSource,
      dependency
    );
    if (!dependencySource) continue;
    await materializePackage(
      dependencySource,
      path.join(destination, "node_modules", dependency),
      nextAncestors
    );
  }
}

async function materializeSymlinks(directory) {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    if (entry.name === ".pnpm") continue;
    const entryPath = path.join(directory, entry.name);
    if (entry.isSymbolicLink()) {
      const source = await realpath(entryPath);
      const sourceStats = await stat(source);
      const packageDefinition = sourceStats.isDirectory()
        ? await stat(path.join(source, "package.json")).catch(() => null)
        : null;
      if (packageDefinition?.isFile()) {
        await materializePackage(source, entryPath);
      } else {
        await rm(entryPath, { recursive: true, force: true });
        await cp(source, entryPath, {
          recursive: sourceStats.isDirectory(),
          dereference: true,
        });
      }
    }
    if ((await stat(entryPath)).isDirectory()) {
      await materializeSymlinks(entryPath);
    }
  }
}

const runtimeNodeModules = path.join(runtimeDirectory, "node_modules");
for (const packageName of await packageEntries(runtimeNodeModules)) {
  const destination = path.join(runtimeNodeModules, packageName);
  await materializePackage(destination, destination);
}
// The migration bundle imports SQLite by package name even when Turbopack
// traces the application through a platform-specific package entrypoint.
await materializePackage(
  projectBetterSqliteSource,
  path.join(runtimeNodeModules, "better-sqlite3")
);
await materializeTracedPackages(
  path.join(standaloneAppDirectory, ".next"),
  path.join(runtimeDirectory, ".next"),
  materializePackage
);
await materializeSymlinks(runtimeDirectory);
await rm(path.join(runtimeNodeModules, ".pnpm"), {
  recursive: true,
  force: true,
});
await mkdir(path.join(runtimeDirectory, ".next"), { recursive: true });
await cp(
  path.join(projectDirectory, ".next", "static"),
  path.join(runtimeDirectory, ".next", "static"),
  { recursive: true }
);
await cp(
  path.join(projectDirectory, "public"),
  path.join(runtimeDirectory, "public"),
  { recursive: true }
);
await cp(
  path.join(projectDirectory, "drizzle"),
  path.join(runtimeDirectory, "drizzle"),
  { recursive: true }
);
await mkdir(path.join(runtimeDirectory, "bin"), { recursive: true });
if (target.startsWith("darwin-")) {
  await buildMacOSNotifierBundle({
    outputDirectory: path.join(runtimeDirectory, "bin"),
    projectDirectory,
  });
}
if (target === "win32-x64") {
  const vswhere = path.join(process.env["ProgramFiles(x86)"] ?? "C:\\Program Files (x86)",
    "Microsoft Visual Studio/Installer/vswhere.exe");
  const visualStudio = spawnSync(vswhere, [
    "-latest", "-products", "*", "-requires", "Microsoft.VisualStudio.Component.VC.Tools.x86.x64",
    "-property", "installationPath",
  ], { encoding: "utf8", windowsHide: true });
  const installation = visualStudio.stdout?.trim();
  if (visualStudio.status !== 0 || !installation) {
    throw new Error("Packaging the Windows sleep inhibitor requires Visual Studio C++ build tools");
  }
  const developerPrompt = path.join(installation, "Common7/Tools/VsDevCmd.bat");
  const source = path.join(projectDirectory, "native/windows/sleep-inhibitor.c");
  const executable = path.join(runtimeDirectory, "bin/switchy-sleep-inhibitor.exe");
  const result = spawnSync(process.env.ComSpec ?? "cmd.exe", ["/d", "/s", "/c",
    `""${developerPrompt}" -no_logo -arch=x64 && cl.exe /nologo /O2 /MT /W4 /WX /Fo"${executable}.obj" /Fe"${executable}" "${source}""`,
  ], { windowsVerbatimArguments: true, stdio: "inherit" });
  if (result.status !== 0) throw new Error("Could not build the Windows sleep inhibitor");
  await rm(`${executable}.obj`, { force: true });
}
await build({
  entryPoints: [path.join(projectDirectory, "scripts", "migrate-database.ts")],
  outfile: path.join(runtimeDirectory, "bin", "migrate.cjs"),
  bundle: true,
  platform: "node",
  target: "node24",
  format: "cjs",
  external: ["better-sqlite3"],
  alias: { "@": projectDirectory },
});
await build({
  entryPoints: [path.join(projectDirectory, "packages/cli/src/lifecycle-worker.ts")],
  outfile: path.join(runtimeDirectory, "bin/lifecycle.cjs"),
  bundle: true,
  platform: "node",
  target: "node24",
  format: "cjs",
});
await writeFile(
  path.join(runtimeDirectory, "switchy-runtime.json"),
  `${JSON.stringify({
    schemaVersion: 1,
    version: releasePackageJson.version,
    target,
    lifecycleProtocol: 2,
    browserMode: target.startsWith("win32-") ? "chromium" : "headless-shell",
    nodeVersion: process.versions.node,
    builtAt: new Date().toISOString(),
  }, null, 2)}\n`
);

console.log("Runtime optimization:", await optimizeRuntime(runtimeDirectory, target));
const archiveName = `switchy-${releasePackageJson.version}-${target}.tar.gz`;
const archivePath = path.join(releaseAssetsDirectory, archiveName);
await rm(archivePath, { force: true });
const archive = spawnSync(
  "tar",
  ["-czf", archivePath, "-C", runtimeDirectory, "."],
  { stdio: "inherit" }
);
if (archive.status !== 0) {
  throw new Error(`tar exited with code ${archive.status}`);
}

const hash = createHash("sha256");
for await (const chunk of createReadStream(archivePath)) hash.update(chunk);
const archiveStats = await stat(archivePath);
await writeFile(
  path.join(releaseAssetsDirectory, `${target}.artifact.json`),
  `${JSON.stringify({
    target,
    file: archiveName,
    sha256: hash.digest("hex"),
    size: archiveStats.size,
  }, null, 2)}\n`
);

console.log(archivePath);
