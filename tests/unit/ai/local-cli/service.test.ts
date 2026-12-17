import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  executable: "/fake/codex",
  loadStatus: vi.fn(),
  saveStatus: vi.fn(),
  deleteStatus: vi.fn(),
  readAccount: vi.fn(),
  listCodexModels: vi.fn(),
  codexVersion: vi.fn(),
  listOpenCodeModels: vi.fn(),
  openCodeVersion: vi.fn(),
  setCodexReasoning: vi.fn(),
  setOpenCodeReasoning: vi.fn(),
  loadStoredCatalog: vi.fn(),
  saveStoredCatalog: vi.fn(),
  validateStoredCatalog: vi.fn(),
  deleteStoredCatalog: vi.fn(),
  retireCodex: vi.fn(),
  retireOpenCode: vi.fn(),
  hasAuthenticatedOpenCodeProviders: vi.fn(),
}));

vi.mock("@/lib/ai/providers/connections/repository", () => ({
  connectionStatusRepository: { load: mocks.loadStatus, save: mocks.saveStatus, delete: mocks.deleteStatus },
}));

vi.mock("@/lib/ai/local-cli/catalog-cache", () => ({
  loadStoredLocalCLICatalog: mocks.loadStoredCatalog,
  saveStoredLocalCLICatalog: mocks.saveStoredCatalog,
  deleteStoredLocalCLICatalog: mocks.deleteStoredCatalog,
  validateLocalCLIModelCatalog: mocks.validateStoredCatalog,
}));

vi.mock("@/lib/ai/local-cli/executable", () => ({
  resolveCLIExecutable: vi.fn(async () => mocks.executable),
}));

vi.mock("@/lib/ai/local-cli/codex-backend", () => ({
  CodexCLIBackend: class {
    readAccount = mocks.readAccount;
    listModels = mocks.listCodexModels;
    getVersion = mocks.codexVersion;
    setModelReasoningEfforts = mocks.setCodexReasoning;
    retire = mocks.retireCodex;
  },
}));

vi.mock("@/lib/ai/local-cli/opencode-backend", () => ({
  OpenCodeCLIBackend: class {
    listModels = mocks.listOpenCodeModels;
    getVersion = mocks.openCodeVersion;
    hasAuthenticatedProviders = mocks.hasAuthenticatedOpenCodeProviders;
    setModelReasoningEfforts = mocks.setOpenCodeReasoning;
    retire = mocks.retireOpenCode;
  },
}));

import { localCLIAuthError, localCLIIncompatibleError } from "@/lib/ai/local-cli/errors";
import {
  clearLocalCLICaches,
  getCachedLocalCLIStatus,
  getStoredLocalCLIStatus,
  getLocalCLIModels,
  getLocalCLIModelCatalog,
  getLocalCLIExecutionTarget,
  getLocalCLIStatus,
  resetLocalCLIProvider,
  shutdownLocalCLIBackends,
  warmLocalCLIStatuses,
} from "@/lib/ai/local-cli/service";

describe("local CLI connection status", () => {
  beforeEach(() => {
    clearLocalCLICaches();
    vi.clearAllMocks();
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    mocks.loadStatus.mockResolvedValue(undefined);
    mocks.saveStatus.mockResolvedValue(undefined);
    mocks.deleteStatus.mockResolvedValue(undefined);
    mocks.executable = "/fake/codex";
    mocks.codexVersion.mockResolvedValue("1.0.0");
    mocks.openCodeVersion.mockResolvedValue("2.0.0");
    mocks.readAccount.mockResolvedValue({ authenticated: true });
    mocks.listCodexModels.mockResolvedValue([{ modelId: "gpt" }]);
    mocks.listOpenCodeModels.mockResolvedValue([{ modelId: "openai/gpt" }]);
    mocks.loadStoredCatalog.mockResolvedValue(null);
    mocks.saveStoredCatalog.mockResolvedValue(undefined);
    mocks.validateStoredCatalog.mockImplementation((models) => models);
    mocks.deleteStoredCatalog.mockResolvedValue(undefined);
    mocks.hasAuthenticatedOpenCodeProviders.mockReturnValue(true);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("reports installation, authentication, and model availability without generation", async () => {
    mocks.executable = "";
    await expect(getLocalCLIStatus("codex_cli", { forceRefresh: true })).resolves.toMatchObject({
      status: "not_installed",
      selectable: false,
    });

    mocks.executable = "/fake/codex";
    mocks.readAccount.mockResolvedValueOnce({ authenticated: false });
    await expect(getLocalCLIStatus("codex_cli", { forceRefresh: true })).resolves.toMatchObject({
      status: "not_authenticated",
      selectable: false,
    });

    mocks.listCodexModels.mockResolvedValueOnce([]);
    await expect(getLocalCLIStatus("codex_cli", { forceRefresh: true })).resolves.toMatchObject({
      status: "no_models",
      selectable: false,
    });

    await expect(getLocalCLIStatus("opencode_cli", { forceRefresh: true })).resolves.toMatchObject({
      status: "ready",
      selectable: true,
      cliVersion: "2.0.0",
      statusMessage: "1 text models available.",
    });
  });

  it("uses the 30-second status cache unless a forced check is requested", async () => {
    await getLocalCLIStatus("codex_cli");
    await getLocalCLIStatus("codex_cli");
    expect(mocks.codexVersion).toHaveBeenCalledTimes(1);
    expect(mocks.listCodexModels).toHaveBeenCalledTimes(1);

    await getLocalCLIStatus("codex_cli", { forceRefresh: true });
    expect(mocks.codexVersion).toHaveBeenCalledTimes(2);
    expect(mocks.listCodexModels).toHaveBeenCalledTimes(2);
  });

  it("keeps the last observed status and marks it stale", async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date("2026-07-16T00:00:00.000Z"));
      await getLocalCLIStatus("codex_cli");
      expect(getCachedLocalCLIStatus("codex_cli")?.status).toBe("ready");

      vi.setSystemTime(new Date("2026-07-16T00:00:31.000Z"));
      expect(getCachedLocalCLIStatus("codex_cli")).toMatchObject({ status: "ready", isStale: true });
    } finally {
      vi.useRealTimers();
    }
  });

  it("restores a saved observation without starting a CLI and rechecks it after expiration", async () => {
    const snapshot = {
      status: "ready", selectable: true, lastCheckedAt: new Date().toISOString(),
      statusMessage: "2 text models available.",
    };
    mocks.loadStatus.mockResolvedValue(snapshot);
    await expect(getStoredLocalCLIStatus("codex_cli")).resolves.toMatchObject({ status: "ready", isStale: false });
    await expect(getLocalCLIStatus("codex_cli")).resolves.toMatchObject({ status: "ready" });
    expect(mocks.readAccount).not.toHaveBeenCalled();
    clearLocalCLICaches();
    mocks.loadStatus.mockResolvedValue({ ...snapshot, lastCheckedAt: new Date(Date.now() - 60_000).toISOString() });
    mocks.readAccount.mockResolvedValue({ authenticated: false });
    await expect(getLocalCLIStatus("codex_cli")).resolves.toMatchObject({ status: "not_authenticated" });
    expect(mocks.saveStatus).toHaveBeenCalledWith("builtin:codex-cli", expect.objectContaining({ status: "not_authenticated" }));
  });

  it("shares concurrent CLI status checks", async () => {
    await Promise.all([getLocalCLIStatus("codex_cli"), getLocalCLIStatus("codex_cli")]);
    expect(mocks.readAccount).toHaveBeenCalledOnce();
    expect(mocks.listCodexModels).toHaveBeenCalledOnce();
  });

  it("warms both CLI statuses independently", async () => {
    mocks.readAccount.mockRejectedValueOnce(new Error("Codex CLI protocol is incompatible"));

    await expect(warmLocalCLIStatuses()).resolves.toBeUndefined();

    expect(mocks.codexVersion).toHaveBeenCalled();
    expect(mocks.openCodeVersion).toHaveBeenCalled();
    expect(mocks.listOpenCodeModels).toHaveBeenCalled();
  });

  it("reports required-protocol failures as incompatible", async () => {
    mocks.readAccount.mockRejectedValueOnce(new Error("Codex CLI protocol is incompatible"));

    await expect(getLocalCLIStatus("codex_cli", { forceRefresh: true })).resolves.toMatchObject({
      status: "incompatible",
      selectable: false,
    });
  });

  it("classifies structured protocol failures as incompatible and logs the cause", async () => {
    const error = localCLIIncompatibleError("OpenCode CLI protocol is incompatible");
    mocks.readAccount.mockRejectedValueOnce(error);

    await expect(getLocalCLIStatus("codex_cli", { forceRefresh: true })).resolves.toMatchObject({
      status: "incompatible",
      selectable: false,
    });
    expect(console.error).toHaveBeenCalledWith(
      expect.stringContaining("codex_cli"),
      error
    );
  });

  it("classifies structured authentication failures as not authenticated", async () => {
    mocks.readAccount.mockRejectedValueOnce(
      localCLIAuthError("OpenCode CLI authentication is unavailable")
    );

    await expect(getLocalCLIStatus("codex_cli", { forceRefresh: true })).resolves.toMatchObject({
      status: "not_authenticated",
      selectable: false,
    });
  });

  it("does not classify transient protocol request failures as incompatible", async () => {
    mocks.readAccount.mockRejectedValueOnce(new Error("OpenCode CLI protocol request failed"));
    await expect(getLocalCLIStatus("codex_cli", { forceRefresh: true })).resolves.toMatchObject({
      status: "error",
      selectable: false,
    });

    const structured = new Error("Codex CLI protocol request timed out");
    mocks.readAccount.mockRejectedValueOnce(structured);
    await expect(getLocalCLIStatus("codex_cli", { forceRefresh: true })).resolves.toMatchObject({
      status: "error",
      selectable: false,
    });
    expect(console.error).toHaveBeenCalledWith(
      expect.stringContaining("codex_cli"),
      structured
    );
  });

  it("reports OpenCode with no authenticated provider as not authenticated", async () => {
    mocks.listOpenCodeModels.mockResolvedValueOnce([]);
    mocks.hasAuthenticatedOpenCodeProviders.mockReturnValueOnce(false);

    await expect(getLocalCLIStatus("opencode_cli", { forceRefresh: true })).resolves.toMatchObject({
      status: "not_authenticated",
      selectable: false,
    });
    expect(mocks.listOpenCodeModels).toHaveBeenCalledOnce();
  });

  it("distinguishes authenticated providers with no usable models", async () => {
    mocks.listOpenCodeModels.mockResolvedValueOnce([]);

    await expect(getLocalCLIStatus("opencode_cli", { forceRefresh: true })).resolves.toMatchObject({
      status: "no_models",
      selectable: false,
    });
  });

  it("caches model catalogs independently and allows an explicit refresh", async () => {
    await getLocalCLIModels("codex_cli");
    await getLocalCLIModels("codex_cli");
    expect(mocks.listCodexModels).toHaveBeenCalledTimes(1);

    await getLocalCLIModels("codex_cli", { forceRefresh: true });
    expect(mocks.listCodexModels).toHaveBeenCalledTimes(2);
  });

  it("does not advertise an expiring empty catalog for an uninstalled CLI", async () => {
    mocks.executable = "";
    await expect(getLocalCLIModelCatalog("codex_cli", { preferCache: true })).rejects.toMatchObject({ type: "invalid_model" });
  });

  it("validates a discovered catalog before caching it in memory", async () => {
    mocks.validateStoredCatalog.mockImplementationOnce(() => {
      throw new Error("Invalid provider catalog metadata");
    });

    await expect(getLocalCLIModels("codex_cli", { forceRefresh: true }))
      .rejects.toThrow("Invalid provider catalog metadata");
    await expect(getLocalCLIModels("codex_cli")).resolves.toEqual([{ modelId: "gpt" }]);

    expect(mocks.listCodexModels).toHaveBeenCalledTimes(2);
    expect(mocks.saveStoredCatalog).toHaveBeenCalledTimes(1);
  });

  it("restores reasoning capabilities from a fresh durable cache without execution-time discovery", async () => {
    mocks.loadStoredCatalog.mockResolvedValue({
      fetchedAt: Date.now(),
      models: [{
        modelId: "gpt",
        label: "GPT",
        description: "",
        supportsReasoning: true,
        supportedReasoningEfforts: ["low", "high"],
        defaultReasoningEffort: "low",
      }],
    });

    await expect(getLocalCLIExecutionTarget("codex_cli", "gpt")).resolves.toMatchObject({
      cliVersion: "1.0.0",
    });
    expect(mocks.setCodexReasoning).toHaveBeenCalledWith("gpt", ["low", "high"]);
    expect(mocks.listCodexModels).not.toHaveBeenCalled();
  });

  it("refreshes an expired catalog even when it still contains the model", async () => {
    mocks.loadStoredCatalog.mockResolvedValue({
      fetchedAt: 1,
      models: [{
        modelId: "gpt",
        label: "GPT",
        description: "",
        supportsReasoning: true,
        supportedReasoningEfforts: ["low"],
        defaultReasoningEffort: "low",
      }],
    });
    mocks.listCodexModels.mockResolvedValue([{
      modelId: "gpt",
      label: "GPT",
      description: "",
      supportsReasoning: true,
      supportedReasoningEfforts: ["high"],
      defaultReasoningEffort: "high",
    }]);

    await expect(getLocalCLIExecutionTarget("codex_cli", "gpt")).resolves.toMatchObject({
      cliVersion: "1.0.0",
    });
    expect(mocks.listCodexModels).toHaveBeenCalledTimes(1);
    expect(mocks.setCodexReasoning).toHaveBeenCalledWith("gpt", ["high"]);
  });

  it("rejects a model that a successful live refresh no longer returns", async () => {
    mocks.loadStoredCatalog.mockResolvedValue({
      fetchedAt: 1,
      models: [{
        modelId: "gpt",
        label: "GPT",
        description: "",
        supportsReasoning: false,
      }],
    });
    mocks.listCodexModels.mockResolvedValue([{
      modelId: "other",
      label: "Other",
      description: "",
      supportsReasoning: false,
    }]);

    await expect(getLocalCLIExecutionTarget("codex_cli", "gpt"))
      .rejects.toMatchObject({ type: "invalid_model" });
    expect(mocks.listCodexModels).toHaveBeenCalledTimes(1);
    expect(mocks.setCodexReasoning).not.toHaveBeenCalled();
  });

  it("attempts one live refresh before failing on an unknown execution model", async () => {
    await expect(getLocalCLIExecutionTarget("opencode_cli", "openai/missing"))
      .rejects.toMatchObject({ type: "invalid_model" });
    expect(mocks.listOpenCodeModels).toHaveBeenCalledTimes(1);
  });

  it("allows an advertised OpenCode free-tier model to use the backend run path", async () => {
    mocks.listOpenCodeModels.mockResolvedValueOnce([{
      modelId: "opencode/muse-spark-1.3-contributor-free",
      label: "Muse Spark",
      description: "",
      supportsReasoning: false,
      upstreamProvider: "opencode",
    }]);
    await expect(getLocalCLIExecutionTarget(
      "opencode_cli",
      "opencode/muse-spark-1.3-contributor-free"
    )).resolves.toMatchObject({ upstreamProvider: "opencode" });
    expect(mocks.listOpenCodeModels).toHaveBeenCalledOnce();
  });

  it("heals a stale execution catalog with a live refresh when the model reappears", async () => {
    mocks.loadStoredCatalog.mockResolvedValue({
      fetchedAt: 1,
      models: [{
        modelId: "openai/stale",
        label: "Stale",
        description: "",
        supportsReasoning: false,
        upstreamProvider: "openai",
      }],
    });
    mocks.listOpenCodeModels.mockResolvedValue([{
      modelId: "openai/healed",
      label: "Healed",
      description: "",
      supportsReasoning: true,
      supportedReasoningEfforts: ["medium"],
      defaultReasoningEffort: "medium",
      upstreamProvider: "openai",
    }]);

    await expect(getLocalCLIExecutionTarget("opencode_cli", "openai/healed")).resolves.toMatchObject({
      cliVersion: "2.0.0",
    });
    expect(mocks.listOpenCodeModels).toHaveBeenCalledTimes(1);
    expect(mocks.listOpenCodeModels).toHaveBeenCalledWith({
      expectedModelId: "openai/healed",
    });
    expect(mocks.saveStoredCatalog).toHaveBeenCalled();
  });

  it("retires the old process and removes durable capabilities after a path change", async () => {
    await getLocalCLIModels("codex_cli", { forceRefresh: true });

    await resetLocalCLIProvider("codex_cli");

    expect(mocks.retireCodex).toHaveBeenCalledOnce();
    expect(mocks.deleteStoredCatalog).toHaveBeenCalledWith("codex_cli");
    mocks.executable = "/fake/new-codex";
    await getLocalCLIModels("codex_cli", { forceRefresh: true });
    expect(mocks.listCodexModels).toHaveBeenCalledTimes(2);
  });

  it("retires supervised processes when a one-shot caller shuts down", async () => {
    await getLocalCLIModels("codex_cli", { forceRefresh: true });
    await getLocalCLIModels("opencode_cli", { forceRefresh: true });

    shutdownLocalCLIBackends();

    expect(mocks.retireCodex).toHaveBeenCalled();
    expect(mocks.retireOpenCode).toHaveBeenCalled();
  });
});
