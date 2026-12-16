import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execute = promisify(execFile);
let systemdCheck: Promise<boolean> | undefined;

export async function supportsStartupRegistration(): Promise<boolean> {
  if (process.platform === "darwin" || process.platform === "win32") return true;
  if (process.platform !== "linux") return false;

  // Linux packages also run on hosts with no systemd user session.
  return systemdCheck ??= execute("systemctl", ["--user", "show", "--property=Version", "--value"], {
    timeout: 2_000,
  }).then(() => true, () => false);
}
