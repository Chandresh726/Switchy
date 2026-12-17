import { execFile, execFileSync } from "node:child_process";
import { readlinkSync } from "node:fs";
import { readlink } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

const BOOT_CLOCK_SKEW_MS = 10_000;
const START_TIME_FUTURE_TOLERANCE_MS = 10_000;
const PROCESS_START_DRIFT_TOLERANCE_MS = 30_000;
const PROCESS_INSPECT_TIMEOUT_MS = 5_000;

export type ProcessVerificationKind = "runtime-lock" | "lock-owner" | "process-record";

export interface RecordedProcessMetadata {
  pid: number;
  startedAt?: string | number;
  processStartedAt?: string | number;
  executablePath?: string;
  entrypoint?: string;
  instanceId?: string;
  switchyHome?: string;
}

type ProcessProbeState = "alive" | "eperm" | "dead";

interface InspectedProcess {
  pid: number;
  startedAtMs: number | null;
  executablePath: string | null;
  commandLine: string | null;
  name: string | null;
}

type ProcessInspectionResult =
  | { status: "found"; process: InspectedProcess }
  | { status: "not_found" }
  | { status: "unavailable" };

export function processIsAlive(pid: number): boolean {
  return probeProcess(pid) !== "dead";
}

export function predatesCurrentBoot(startedAt?: string | number): boolean {
  try {
    return Boolean(
      startedAt
      && (typeof startedAt === "number" ? startedAt : Date.parse(startedAt))
        < Date.now() - os.uptime() * 1000 - BOOT_CLOCK_SKEW_MS
    );
  } catch {
    // Restricted environments may not expose uptime. Retain the PID check.
    return false;
  }
}

export function buildProcessLockMetadata(extra: Record<string, unknown> = {}): {
  pid: number;
  startedAt: string;
  processStartedAt: string;
  executablePath: string;
  entrypoint?: string;
  instanceId?: string;
  switchyHome?: string;
} & Record<string, unknown> {
  const now = Date.now();
  const uptimeMs = Math.max(0, Math.round(process.uptime() * 1000));
  return {
    ...extra,
    pid: process.pid,
    startedAt: new Date(now).toISOString(),
    processStartedAt: new Date(now - uptimeMs).toISOString(),
    executablePath: process.execPath,
    ...(process.argv[1] ? { entrypoint: process.argv[1] } : {}),
    ...(process.env.SWITCHY_INSTANCE_ID ? { instanceId: process.env.SWITCHY_INSTANCE_ID } : {}),
    ...(process.env.SWITCHY_HOME ? { switchyHome: process.env.SWITCHY_HOME } : {}),
  };
}

function probeProcess(pid: number): ProcessProbeState {
  if (!Number.isInteger(pid) || pid <= 0) return "dead";
  try {
    process.kill(pid, 0);
    return "alive";
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ESRCH") return "dead";
    if (code === "EPERM") return "eperm";
    throw error;
  }
}

function toTimestampMs(value?: string | number): number | null {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value === "string" && value.length > 0) {
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function normalizePath(value: string): string {
  const normalized = value.replaceAll("\\", "/");
  return process.platform === "win32" ? normalized.toLowerCase() : normalized;
}

function executableBasename(value: string | null | undefined): string | null {
  if (!value) return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  const parts = trimmed.split(/[/\\]/u);
  const base = parts[parts.length - 1] ?? "";
  if (!base) return null;
  return base.replace(/\.exe$/iu, "").toLowerCase();
}

function isBrandedSwitchyTitle(text: string | null | undefined): boolean {
  if (!text) return false;
  return /^(?:Switchy(?:\s+Dev)?|next-server(?:\s+\([^)]+\))?)$/u.test(text.trim());
}

function isSwitchyOrNodeProcess(proc: InspectedProcess): boolean {
  if (isBrandedSwitchyTitle(proc.commandLine) || isBrandedSwitchyTitle(proc.name)) {
    return true;
  }
  const base = executableBasename(proc.executablePath) ?? executableBasename(proc.name);
  if (base !== null) {
    return /^(?:node(?:-\d+(?:\.\d+)*)?|nodejs|switchy|tsx)$/u.test(base);
  }
  if (proc.commandLine) {
    const firstToken = proc.commandLine.trim().split(/\s+/u)[0]?.replace(/^["']|["']$/gu, "");
    const tokenBase = executableBasename(firstToken);
    if (tokenBase !== null) {
      return /^(?:node(?:-\d+(?:\.\d+)*)?|nodejs|switchy|tsx)$/u.test(tokenBase);
    }
  }
  return false;
}

function matchesSwitchyRuntimeCommandLine(commandLine: string): boolean {
  if (isBrandedSwitchyTitle(commandLine)) return true;
  const normalized = commandLine.replaceAll("\\", "/").toLowerCase();
  return (
    normalized.includes("server.js")
    || normalized.includes("migrate.cjs")
    || normalized.includes("migrate-database")
    || /(?:^|[/\s"'])next(?:\.js)?(?:\s|$|["'])/u.test(normalized)
    || normalized.includes("vitest")
    || normalized.includes("switchy")
  );
}

function matchesEnrichedMetadata(metadata: RecordedProcessMetadata, proc: InspectedProcess): boolean {
  const brandedTitle = isBrandedSwitchyTitle(proc.commandLine) || isBrandedSwitchyTitle(proc.name);

  if (metadata.executablePath) {
    const expectedBase = executableBasename(metadata.executablePath);
    if (proc.executablePath) {
      const actualBase = executableBasename(proc.executablePath);
      if (!expectedBase || !actualBase || actualBase !== expectedBase) return false;
      if (
        process.platform === "win32"
        && !metadata.executablePath.includes("~")
        && !proc.executablePath.includes("~")
        && normalizePath(proc.executablePath) !== normalizePath(metadata.executablePath)
      ) {
        return false;
      }
    } else if (proc.name && !brandedTitle) {
      const actualBase = executableBasename(proc.name);
      if (!expectedBase || !actualBase || actualBase !== expectedBase) return false;
    }
  }

  if (metadata.entrypoint && proc.commandLine) {
    if (brandedTitle && /(?:^|[/\\])(?:server\.js|next(?:\.js)?)$/iu.test(metadata.entrypoint)) {
      return true;
    }
    const normalizedCmd = normalizePath(proc.commandLine);
    const normalizedEntry = normalizePath(metadata.entrypoint);
    if (normalizedEntry.includes("/app/versions/")) {
      return normalizedCmd.includes(normalizedEntry);
    }
    const entryBase = path.posix.basename(normalizedEntry);
    if (!normalizedCmd.includes(normalizedEntry) && !normalizedCmd.includes(entryBase)) {
      return false;
    }
    if (metadata.switchyHome) {
      const normalizedHome = normalizePath(metadata.switchyHome);
      if (
        !normalizedCmd.includes(normalizedHome)
        && /(?:^|["'\s])(?:[a-z]:)?\/[^"'\s]*\/app\/versions\//iu.test(normalizedCmd)
      ) {
        return false;
      }
    }
  }

  return true;
}

function evaluateRecordedProcess(
  metadata: RecordedProcessMetadata,
  kind: ProcessVerificationKind,
  probe: ProcessProbeState,
  inspection: ProcessInspectionResult
): boolean {
  if (probe === "dead") return false;
  const accessDenied = probe === "eperm";

  if (inspection.status === "not_found") return false;
  if (inspection.status === "unavailable") {
    // Do not treat an EPERM error as an active runtime without verified identity.
    return !accessDenied;
  }

  const proc = inspection.process;
  const lockTimeMs = toTimestampMs(metadata.startedAt);
  if (proc.startedAtMs !== null && lockTimeMs !== null) {
    if (proc.startedAtMs > lockTimeMs + START_TIME_FUTURE_TOLERANCE_MS) {
      return false;
    }
  }

  const recordedProcStartMs = toTimestampMs(metadata.processStartedAt);
  if (proc.startedAtMs !== null && recordedProcStartMs !== null) {
    if (Math.abs(proc.startedAtMs - recordedProcStartMs) > PROCESS_START_DRIFT_TOLERANCE_MS) {
      return false;
    }
  }

  if (accessDenied && proc.executablePath === null && proc.commandLine === null) {
    if (!metadata.executablePath || !metadata.processStartedAt || !proc.name || proc.startedAtMs === null) {
      return false;
    }
    const expectedBase = executableBasename(metadata.executablePath);
    const actualBase = executableBasename(proc.name);
    return Boolean(expectedBase && actualBase && expectedBase === actualBase);
  }

  if (!isSwitchyOrNodeProcess(proc)) return false;
  if (!matchesEnrichedMetadata(metadata, proc)) return false;

  if (
    (kind === "runtime-lock" || kind === "process-record")
    && !metadata.entrypoint
    && proc.commandLine !== null
    && !matchesSwitchyRuntimeCommandLine(proc.commandLine)
  ) {
    return false;
  }

  return true;
}

function windowsPowerShellPath(): string {
  return path.join(
    process.env.SystemRoot ?? "C:\\Windows",
    "System32",
    "WindowsPowerShell",
    "v1.0",
    "powershell.exe"
  );
}

function windowsInspectArgs(pid: number): string[] {
  const script = [
    "$ErrorActionPreference = 'Stop'",
    "$ProgressPreference = 'SilentlyContinue'",
    `$p = Get-CimInstance Win32_Process -Filter "ProcessId = ${pid}" -ErrorAction SilentlyContinue | Select-Object -First 1 ProcessId, Name, ExecutablePath, CommandLine, @{n='CreationDateMs';e={if ($_.CreationDate) { ([DateTimeOffset]$_.CreationDate).ToUnixTimeMilliseconds() } else { $null }}}`,
    "if ($p) { $p | ConvertTo-Json -Compress }",
  ].join("; ");
  return [
    "-NoProfile",
    "-NonInteractive",
    "-EncodedCommand",
    Buffer.from(script, "utf16le").toString("base64"),
  ];
}

function parseWindowsProcessJson(pid: number, stdout: string): ProcessInspectionResult {
  const trimmed = stdout.trim();
  if (!trimmed) return { status: "not_found" };
  try {
    const parsed = JSON.parse(trimmed) as {
      ProcessId?: unknown;
      Name?: unknown;
      ExecutablePath?: unknown;
      CommandLine?: unknown;
      CreationDateMs?: unknown;
    };
    if (parsed.ProcessId !== pid) return { status: "not_found" };
    return {
      status: "found",
      process: {
        pid,
        startedAtMs: typeof parsed.CreationDateMs === "number" && Number.isFinite(parsed.CreationDateMs)
          ? parsed.CreationDateMs
          : null,
        executablePath: typeof parsed.ExecutablePath === "string" && parsed.ExecutablePath.length > 0
          ? parsed.ExecutablePath
          : null,
        commandLine: typeof parsed.CommandLine === "string" && parsed.CommandLine.length > 0
          ? parsed.CommandLine
          : null,
        name: typeof parsed.Name === "string" && parsed.Name.length > 0
          ? parsed.Name
          : null,
      },
    };
  } catch {
    return { status: "unavailable" };
  }
}

function parsePosixPsOutput(
  pid: number,
  stdout: string,
  linuxExe: string | null
): ProcessInspectionResult {
  const lines = stdout.trim().split(/\r?\n/u).map((line) => line.trim()).filter(Boolean);
  const line = lines[0];
  if (!line) return { status: "not_found" };
  const match = /^\s*([A-Za-z]{3}\s+[A-Za-z]{3}\s+\d{1,2}\s+\d{2}:\d{2}:\d{2}\s+\d{4})\s+(.+?)\s*$/u.exec(line);
  if (!match) return { status: "unavailable" };
  const startedAtMs = Date.parse(match[1]);
  const commandLine = match[2].trim();
  const branded = isBrandedSwitchyTitle(commandLine);
  const firstToken = branded ? commandLine : commandLine.split(/\s+/u)[0]?.replace(/^["']|["']$/gu, "");
  const name = linuxExe
    ? path.posix.basename(linuxExe)
    : branded
      ? commandLine
      : firstToken
        ? path.posix.basename(firstToken)
        : null;
  return {
    status: "found",
    process: {
      pid,
      startedAtMs: Number.isFinite(startedAtMs) ? startedAtMs : null,
      executablePath: linuxExe,
      commandLine,
      name,
    },
  };
}

async function inspectProcess(pid: number): Promise<ProcessInspectionResult> {
  if (process.platform === "win32") {
    return new Promise((resolve) => {
      execFile(
        windowsPowerShellPath(),
        windowsInspectArgs(pid),
        { windowsHide: true, timeout: PROCESS_INSPECT_TIMEOUT_MS, encoding: "utf8" },
        (error, stdout) => {
          if (error) {
            resolve({ status: "unavailable" });
            return;
          }
          resolve(parseWindowsProcessJson(pid, stdout));
        }
      );
    });
  }

  const linuxExe = process.platform === "linux"
    ? await readlink(`/proc/${pid}/exe`).catch(() => null)
    : null;
  return new Promise((resolve) => {
    execFile(
      "ps",
      ["-p", String(pid), "-o", "lstart=,args="],
      {
        env: { ...process.env, LC_ALL: "C", LANG: "C" },
        timeout: PROCESS_INSPECT_TIMEOUT_MS,
        encoding: "utf8",
      },
      (error, stdout, stderr) => {
        if (error) {
          const exitCode = (error as { code?: number | string }).code;
          if (exitCode === 1 && !stdout.trim() && !stderr.trim()) {
            resolve({ status: "not_found" });
            return;
          }
          resolve({ status: "unavailable" });
          return;
        }
        resolve(parsePosixPsOutput(pid, stdout, linuxExe));
      }
    );
  });
}

function inspectProcessSync(pid: number): ProcessInspectionResult {
  if (process.platform === "win32") {
    try {
      const stdout = execFileSync(
        windowsPowerShellPath(),
        windowsInspectArgs(pid),
        { windowsHide: true, timeout: PROCESS_INSPECT_TIMEOUT_MS, encoding: "utf8" }
      );
      return parseWindowsProcessJson(pid, stdout);
    } catch {
      return { status: "unavailable" };
    }
  }

  let linuxExe: string | null = null;
  if (process.platform === "linux") {
    try { linuxExe = readlinkSync(`/proc/${pid}/exe`); } catch { linuxExe = null; }
  }
  try {
    const stdout = execFileSync(
      "ps",
      ["-p", String(pid), "-o", "lstart=,args="],
      {
        env: { ...process.env, LC_ALL: "C", LANG: "C" },
        timeout: PROCESS_INSPECT_TIMEOUT_MS,
        encoding: "utf8",
      }
    );
    return parsePosixPsOutput(pid, stdout, linuxExe);
  } catch (error) {
    const status = (error as { status?: number | null; stdout?: string; stderr?: string });
    if (status.status === 1 && !status.stdout?.trim() && !status.stderr?.trim()) {
      return { status: "not_found" };
    }
    return { status: "unavailable" };
  }
}

export async function isRecordedProcessActive(
  metadata: RecordedProcessMetadata,
  kind: ProcessVerificationKind
): Promise<boolean> {
  if (!Number.isInteger(metadata.pid) || metadata.pid <= 0) return false;
  if (predatesCurrentBoot(metadata.startedAt) || predatesCurrentBoot(metadata.processStartedAt)) {
    return false;
  }
  const probe = probeProcess(metadata.pid);
  if (probe === "dead") return false;
  const inspection = await inspectProcess(metadata.pid);
  return evaluateRecordedProcess(metadata, kind, probe, inspection);
}

export function isRecordedProcessActiveSync(
  metadata: RecordedProcessMetadata,
  kind: ProcessVerificationKind
): boolean {
  if (!Number.isInteger(metadata.pid) || metadata.pid <= 0) return false;
  if (predatesCurrentBoot(metadata.startedAt) || predatesCurrentBoot(metadata.processStartedAt)) {
    return false;
  }
  const probe = probeProcess(metadata.pid);
  if (probe === "dead") return false;
  const inspection = inspectProcessSync(metadata.pid);
  return evaluateRecordedProcess(metadata, kind, probe, inspection);
}
