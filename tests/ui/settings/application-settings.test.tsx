import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";

import { ApplicationSettings } from "@/components/settings/application-settings";

const mocks = vi.hoisted(() => ({ status: vi.fn(), patch: vi.fn(), keepAwake: vi.fn() }));
vi.mock("@/lib/api/clients/lifecycle", () => ({
  getLifecycleStatus: mocks.status,
  patchLifecyclePreferences: mocks.patch,
}));
vi.mock("sonner", () => ({ toast: { error: vi.fn() } }));

const initial = {
  supported: true, startupSupported: true, keepAwakeSupported: true, managerRunning: true,
  preferences: { startAtLogin: false, openAtLogin: false, automaticUpdates: false, consented: false, running: true, port: 6767 },
  update: { phase: "idle", latestVersion: null, lastCheckedAt: null, message: null, failedVersion: null },
};
function renderSettings() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  return render(<QueryClientProvider client={client}><ApplicationSettings keepDeviceAwake={false} onKeepDeviceAwakeChange={mocks.keepAwake} /></QueryClientProvider>);
}
beforeEach(() => {
  vi.clearAllMocks();
  mocks.status.mockResolvedValue(initial);
  mocks.patch.mockResolvedValue(initial);
});

it("keeps all four toggles in one card and saves them independently", async () => {
  renderSettings();
  const startup = await screen.findByRole("switch", { name: "Start Switchy at sign-in" });
  await waitFor(() => expect(startup.hasAttribute("disabled")).toBe(false));
  expect(screen.getAllByRole("switch")).toHaveLength(4);
  expect(screen.getByText(/Prevents idle sleep during work/)).toBeTruthy();
  expect(screen.getByText(/computer running Switchy/)).toBeTruthy();
  expect(screen.getByText("Enable Start Switchy at sign-in first.")).toBeTruthy();
  expect(screen.getByText(/Check every 30 minutes/)).toBeTruthy();
  fireEvent.click(screen.getByRole("switch", { name: "Keep awake while scraping or matching" }));
  expect(mocks.keepAwake).toHaveBeenCalledWith(true);
  fireEvent.click(startup);
  await waitFor(() => expect(mocks.patch).toHaveBeenCalledWith({ startAtLogin: true }, expect.anything()));
  await waitFor(() => expect(screen.getByRole("switch", { name: "Install updates automatically" }).hasAttribute("disabled")).toBe(false));
  fireEvent.click(screen.getByRole("switch", { name: "Install updates automatically" }));
  await waitFor(() => expect(mocks.patch).toHaveBeenCalledWith({ automaticUpdates: true }, expect.anything()));
  expect(screen.queryByText(/Installed version/)).toBeNull();
  expect(screen.queryByRole("button", { name: "Check now" })).toBeNull();
});

it("keeps the power toggle usable while lifecycle controls are disabled in development", async () => {
  mocks.status.mockResolvedValue({ ...initial, supported: false, startupSupported: false });
  renderSettings();
  await waitFor(() => expect(screen.getByRole("switch", { name: "Keep awake while scraping or matching" }).hasAttribute("disabled")).toBe(false));
  for (const name of ["Start Switchy at sign-in", "Open Switchy at sign-in", "Install updates automatically"]) {
    expect(screen.getByRole("switch", { name }).hasAttribute("disabled")).toBe(true);
  }
});

it("only disables the power toggle when the host does not have a sleep inhibitor", async () => {
  mocks.status.mockResolvedValue({ ...initial, keepAwakeSupported: false });
  renderSettings();
  expect(await screen.findByText("Sleep protection is unavailable on this host.")).toBeTruthy();
  expect(screen.getByRole("switch", { name: "Keep awake while scraping or matching" }).hasAttribute("disabled")).toBe(true);
  expect(screen.getByRole("switch", { name: "Install updates automatically" }).hasAttribute("disabled")).toBe(false);
});
