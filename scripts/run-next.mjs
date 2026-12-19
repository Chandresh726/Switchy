import { spawn } from "node:child_process";
import path from "node:path";

const DEFAULT_START_PORT = 6767;

function parseValidPort(value) {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!/^\d+$/u.test(trimmed)) return null;
  const parsed = Number.parseInt(trimmed, 10);
  return parsed >= 1 && parsed <= 65_535 ? parsed : null;
}

function hasExplicitPortArg(args) {
  return args.some((arg) => (
    arg === "-p"
    || arg === "--port"
    || arg.startsWith("-p=")
    || arg.startsWith("--port=")
  ));
}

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

const forwardedArgs = process.argv.slice(3);
const resolvedStartPort = mode === "start" && !hasExplicitPortArg(forwardedArgs)
  ? (parseValidPort(process.env.PORT) ?? DEFAULT_START_PORT)
  : null;
const nextArgs = resolvedStartPort !== null
  ? [nextCli, mode, ...forwardedArgs, "--port", String(resolvedStartPort)]
  : [nextCli, mode, ...forwardedArgs];

await new Promise((resolve, reject) => {
  const child = spawn(process.execPath, nextArgs, {
    cwd: projectDirectory,
    env: {
      ...process.env,
      ...(resolvedStartPort !== null ? { PORT: String(resolvedStartPort) } : {}),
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
