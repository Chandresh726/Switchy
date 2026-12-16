import { spawn } from "node:child_process";
import path from "node:path";

const mode = process.argv[2];
if (mode !== "dev" && mode !== "start") {
  console.error("Usage: node scripts/run-next.mjs <dev|start> [args...]");
  process.exit(1);
}

const projectDirectory = process.cwd();
const nextCli = path.join(projectDirectory, "node_modules", "next", "dist", "bin", "next");
const existingNodeOptions = process.env.NODE_OPTIONS?.trim();
const nodeOptions = [
  existingNodeOptions,
  "--require=./scripts/switchy-process-title.cjs",
]
  .filter(Boolean)
  .join(" ");

await new Promise((resolve, reject) => {
  const child = spawn(process.execPath, [nextCli, mode, ...process.argv.slice(3)], {
    cwd: projectDirectory,
    env: {
      ...process.env,
      NODE_ENV: mode === "dev" ? "development" : "production",
      SWITCHY_MACOS_NOTIFICATION_HELPER: path.join(
        projectDirectory,
        ".switchy-build",
        "native",
        "macos",
        "Switchy Notifications.app",
        "Contents",
        "MacOS",
        "SwitchyNotifier"
      ),
      SWITCHY_PROCESS_TITLE: mode === "dev" ? "Switchy Dev" : "Switchy",
      NODE_OPTIONS: nodeOptions,
    },
    stdio: "inherit",
  });
  child.once("error", reject);
  child.once("exit", (code, signal) => {
    if (code === 0) resolve();
    else if (signal) reject(new Error(`next ${mode} exited with signal ${signal}`));
    else process.exit(code ?? 1);
  });
});
