import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  assertAppRequest: vi.fn(),
  getSchedulerEnabled: vi.fn(),
  restartScheduler: vi.fn(),
  stopScheduler: vi.fn(),
  handleSchedulerDisabled: vi.fn(),
  handleSchedulerEnabled: vi.fn(),
  refreshSleepProtection: vi.fn(),
  syncSchedulerHost: vi.fn(),
  getSettingsWithDefaults: vi.fn(),
  parseSettingsUpdateBody: vi.fn(),
  upsertSettings: vi.fn(),
  getCachedProviderModelDefinition: vi.fn(),
}));

vi.mock("@/lib/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api")>()),
  assertAppRequest: mocks.assertAppRequest,
}));

vi.mock("@/lib/jobs/scheduler", () => ({
  getSchedulerEnabled: mocks.getSchedulerEnabled,
  restartScheduler: mocks.restartScheduler,
  stopScheduler: mocks.stopScheduler,
  handleSchedulerDisabled: mocks.handleSchedulerDisabled,
  handleSchedulerEnabled: mocks.handleSchedulerEnabled,
}));

vi.mock("@/lib/runtime/activity-sleep-inhibitor", () => ({
  getActivitySleepInhibitor: () => ({ refresh: mocks.refreshSleepProtection }),
}));

vi.mock("@/lib/jobs/scheduler-host", () => ({
  syncSchedulerHost: mocks.syncSchedulerHost,
}));

vi.mock("@/lib/settings/settings-service", () => ({
  DEFAULT_SETTINGS: {},
  getSettingsWithDefaults: mocks.getSettingsWithDefaults,
  parseSettingsUpdateBody: mocks.parseSettingsUpdateBody,
  upsertSettings: mocks.upsertSettings,
}));

vi.mock("@/lib/ai/providers/catalog/service", () => ({
  getCachedProviderModelDefinition: mocks.getCachedProviderModelDefinition,
}));

import { GET, PATCH } from "@/app/api/settings/route";

describe("settings route", () => {
  it("allows unrelated settings to save when an old fallback is unavailable", async () => {
    mocks.getSettingsWithDefaults.mockResolvedValue({ matcher_fallback_enabled: "true", matcher_fallback_provider_id: "deleted", matcher_fallback_model: "old" });
    mocks.getCachedProviderModelDefinition.mockResolvedValue(null);
    const response = await PATCH(new Request("http://localhost/api/settings", {
      method: "PATCH", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ scraper_keep_device_awake: false }),
    }));
    expect(response.status).toBe(200);
    expect(mocks.getCachedProviderModelDefinition).not.toHaveBeenCalled();
  });

  it("refreshes active work protection independently of the scheduler", async () => {
    mocks.parseSettingsUpdateBody.mockReturnValue({
      updates: [{ key: "scraper_keep_device_awake", value: "false" }],
      cronUpdated: false, enabledChanged: false, newEnabledValue: null, keepAwakeChanged: true,
    });
    const response = await PATCH(new Request("http://localhost/api/settings", {
      method: "PATCH", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ scraper_keep_device_awake: false }),
    }));
    expect(response.status).toBe(200);
    expect(mocks.refreshSleepProtection).toHaveBeenCalledOnce();
    expect(mocks.restartScheduler).not.toHaveBeenCalled();
    expect(mocks.syncSchedulerHost).not.toHaveBeenCalled();
  });
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getSettingsWithDefaults.mockResolvedValue({
      matcher_model: "gpt-4.1-mini",
      matcher_provider_id: "provider-1",
      matcher_reasoning_effort: "medium",
    });
    mocks.parseSettingsUpdateBody.mockReturnValue({
      updates: [],
      cronUpdated: false,
      enabledChanged: false,
      newEnabledValue: null,
    });
    mocks.upsertSettings.mockResolvedValue(undefined);
    mocks.getSchedulerEnabled.mockResolvedValue(true);
    mocks.restartScheduler.mockResolvedValue(undefined);
    mocks.handleSchedulerDisabled.mockResolvedValue(undefined);
    mocks.handleSchedulerEnabled.mockResolvedValue(undefined);
    mocks.refreshSleepProtection.mockResolvedValue(undefined);
    mocks.syncSchedulerHost.mockResolvedValue("installed");
    mocks.getCachedProviderModelDefinition.mockResolvedValue({
      reasoningControl: {
        kind: "effort",
        options: ["low", "medium", "high"].map((value) => ({ value })),
        defaultValue: "medium",
      },
    });
  });

  it("rejects enabling fallback without a model", async () => {
    const response = await PATCH(new Request("http://localhost/api/settings", {
      method: "PATCH", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ matcher_fallback_enabled: true }),
    }));
    expect(response.status).toBe(400);
    expect(mocks.upsertSettings).not.toHaveBeenCalled();
  });

  it("rejects a fallback identical to its primary", async () => {
    const response = await PATCH(new Request("http://localhost/api/settings", {
      method: "PATCH", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ matcher_fallback_enabled: true, matcher_fallback_provider_id: "provider-1", matcher_fallback_model: "gpt-4.1-mini" }),
    }));
    expect(response.status).toBe(400);
    expect(mocks.upsertSettings).not.toHaveBeenCalled();
  });

  it.each([false, true])("saves a primary model and disables duplicate fallbacks (analysis inherits primary: %s)", async (inheritsPrimary) => {
    mocks.getSettingsWithDefaults.mockResolvedValue({
      matcher_provider_id: "provider-1", matcher_model: "previous", matcher_reasoning_effort: "",
      job_analysis_provider_id: inheritsPrimary ? "" : "provider-1",
      job_analysis_model: inheritsPrimary ? "" : "analysis",
      matcher_fallback_enabled: "true", matcher_fallback_provider_id: "provider-2", matcher_fallback_model: "backup",
      job_analysis_fallback_enabled: "true", job_analysis_fallback_provider_id: "provider-2", job_analysis_fallback_model: "backup",
    });
    const response = await PATCH(new Request("http://localhost/api/settings", {
      method: "PATCH", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ matcher_model: "backup", matcher_provider_id: "provider-2" }),
    }));
    expect(response.status).toBe(200);
    expect(mocks.parseSettingsUpdateBody).toHaveBeenCalledWith(expect.objectContaining({
      matcher_model: "backup", matcher_provider_id: "provider-2", matcher_fallback_enabled: false,
    }));
    expect(mocks.parseSettingsUpdateBody.mock.calls[0][0].job_analysis_fallback_enabled).toBe(inheritsPrimary ? false : undefined);
  });

  it("validates a configured fallback and reconciles its own reasoning effort", async () => {
    const response = await PATCH(new Request("http://localhost/api/settings", {
      method: "PATCH", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ job_analysis_fallback_enabled: true, job_analysis_fallback_provider_id: "backup", job_analysis_fallback_model: "backup-model", job_analysis_fallback_reasoning_effort: "low" }),
    }));
    expect(response.status).toBe(200);
    expect(mocks.getCachedProviderModelDefinition).toHaveBeenCalledWith("backup", "backup-model");
    expect(mocks.parseSettingsUpdateBody).toHaveBeenCalledWith(expect.objectContaining({ job_analysis_fallback_reasoning_effort: "low" }));
  });

  it("returns settings from service", async () => {
    const response = await GET(new Request("http://localhost/api/settings"));
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.matcher_model).toBe("gpt-4.1-mini");
  });

  it("returns 400 with typed code for invalid AI settings payload", async () => {
    const request = new Request("http://localhost/api/settings", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        matcher_reasoning_effort: "ultra",
      }),
    });

    const response = await PATCH(request);
    const body = await response.json();

    expect(response.status).toBe(400);
    expect(body.code).toBe("invalid_request");
    expect(mocks.parseSettingsUpdateBody).not.toHaveBeenCalled();
  });

  it("rejects unknown setting keys instead of silently ignoring them", async () => {
    const request = new Request("http://localhost/api/settings", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ theme: "dark" }),
    });

    const response = await PATCH(request);

    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toMatchObject({
      code: "invalid_request",
      requestId: expect.any(String),
    });
    expect(mocks.parseSettingsUpdateBody).not.toHaveBeenCalled();
  });

  it("clears a legacy effort when the provider publishes no exact choices", async () => {
    mocks.getCachedProviderModelDefinition.mockResolvedValue({
      reasoningControl: { kind: "provider_default" },
    });
    const request = new Request("http://localhost/api/settings", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ matcher_reasoning_effort: "medium" }),
    });

    const response = await PATCH(request);

    expect(response.status).toBe(200);
    expect(mocks.parseSettingsUpdateBody).toHaveBeenCalledWith(
      expect.objectContaining({ matcher_reasoning_effort: "" })
    );
  });

  it("accepts a provider-native value advertised by the selected model", async () => {
    mocks.getCachedProviderModelDefinition.mockResolvedValue({
      reasoningControl: {
        kind: "effort",
        options: [{ value: "xhigh" }, { value: "max" }],
        defaultValue: "xhigh",
      },
    });
    const request = new Request("http://localhost/api/settings", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ matcher_reasoning_effort: "max" }),
    });

    const response = await PATCH(request);

    expect(response.status).toBe(200);
    expect(mocks.parseSettingsUpdateBody).toHaveBeenCalledWith(
      expect.objectContaining({ matcher_reasoning_effort: "max" })
    );
  });

  it("rejects whitespace-normalized reasoning identifiers", async () => {
    mocks.getCachedProviderModelDefinition.mockResolvedValue({
      reasoningControl: {
        kind: "effort",
        options: [{ value: "xhigh" }, { value: "max" }],
        defaultValue: "xhigh",
      },
    });
    const request = new Request("http://localhost/api/settings", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ matcher_reasoning_effort: " max " }),
    });

    const response = await PATCH(request);

    expect(response.status).toBe(400);
    expect(mocks.parseSettingsUpdateBody).not.toHaveBeenCalled();
  });

  it("accepts cover_letter_focus as JSON string for backward compatibility", async () => {
    mocks.parseSettingsUpdateBody.mockReturnValue({
      updates: [{ key: "cover_letter_focus", value: "[\"skills\",\"experience\"]" }],
      cronUpdated: false,
      enabledChanged: false,
      newEnabledValue: null,
    });

    const request = new Request("http://localhost/api/settings", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        cover_letter_focus: "[\"skills\",\"experience\"]",
      }),
    });

    const response = await PATCH(request);

    expect(response.status).toBe(200);
    expect(mocks.parseSettingsUpdateBody).toHaveBeenCalledTimes(1);
    expect(mocks.upsertSettings).toHaveBeenCalledWith([
      { key: "cover_letter_focus", value: "[\"skills\",\"experience\"]" },
    ]);
  });

  it("accepts follow-up writing settings payload", async () => {
    mocks.parseSettingsUpdateBody.mockReturnValue({
      updates: [
        { key: "follow_up_tone", value: "friendly" },
        { key: "follow_up_length", value: "short" },
      ],
      cronUpdated: false,
      enabledChanged: false,
      newEnabledValue: null,
    });

    const request = new Request("http://localhost/api/settings", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        follow_up_tone: "friendly",
        follow_up_length: "short",
      }),
    });

    const response = await PATCH(request);

    expect(response.status).toBe(200);
    expect(mocks.parseSettingsUpdateBody).toHaveBeenCalledTimes(1);
    expect(mocks.upsertSettings).toHaveBeenCalledWith([
      { key: "follow_up_tone", value: "friendly" },
      { key: "follow_up_length", value: "short" },
    ]);
  });

  it("stops scheduler when scheduler_enabled changes to false", async () => {
    mocks.parseSettingsUpdateBody.mockReturnValue({
      updates: [{ key: "scheduler_enabled", value: "false" }],
      cronUpdated: false,
      enabledChanged: true,
      newEnabledValue: false,
    });

    const request = new Request("http://localhost/api/settings", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ scheduler_enabled: false }),
    });

    const response = await PATCH(request);

    expect(response.status).toBe(200);
    expect(mocks.upsertSettings).toHaveBeenCalledWith([
      { key: "scheduler_enabled", value: "false" },
    ]);
    expect(mocks.stopScheduler).toHaveBeenCalledTimes(1);
    expect(mocks.restartScheduler).not.toHaveBeenCalled();
  });

  it("restarts scheduler when cron changes and scheduler is enabled", async () => {
    mocks.parseSettingsUpdateBody.mockReturnValue({
      updates: [{ key: "scheduler_cron", value: "*/5 * * * *" }],
      cronUpdated: true,
      enabledChanged: false,
      newEnabledValue: null,
    });
    mocks.getSchedulerEnabled.mockResolvedValue(true);

    const request = new Request("http://localhost/api/settings", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ scheduler_cron: "*/5 * * * *" }),
    });

    const response = await PATCH(request);

    expect(response.status).toBe(200);
    expect(mocks.getSchedulerEnabled).toHaveBeenCalledTimes(1);
    expect(mocks.restartScheduler).toHaveBeenCalledTimes(1);
    expect(mocks.stopScheduler).not.toHaveBeenCalled();
  });
});
