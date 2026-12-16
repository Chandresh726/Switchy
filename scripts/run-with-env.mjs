import { spawn } from "node:child_process";

const args = process.argv.slice(2);
const envUpdates = {};
let commandIndex = 0;

while (commandIndex < args.length) {
  const token = args[commandIndex];
  if (token === "--") {
    commandIndex += 1;
    break;
  }
  const separator = token.indexOf("=");
  if (separator <= 0) break;
  envUpdates[token.slice(0, separator)] = token.slice(separator + 1);
  commandIndex += 1;
}

const command = args[commandIndex];
const commandArgs = args.slice(commandIndex + 1);
if (!command) {
  console.error("Usage: node scripts/run-with-env.mjs KEY=VALUE... [--] <command> [args...]");
  process.exit(1);
}

const resolvedCommand = command === "node" ? process.execPath : command;

await new Promise((resolve, reject) => {
  const child = spawn(resolvedCommand, commandArgs, {
    cwd: process.cwd(),
    env: {
      ...process.env,
      ...envUpdates,
    },
    shell: process.platform === "win32" && command !== "node",
    stdio: "inherit",
  });
  child.once("error", reject);
  child.once("exit", (code, signal) => {
    if (code === 0) resolve();
    else if (signal) reject(new Error(`${command} exited with signal ${signal}`));
    else process.exit(code ?? 1);
  });
});
