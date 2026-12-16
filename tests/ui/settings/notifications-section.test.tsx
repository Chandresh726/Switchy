import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { NotificationsSection } from "@/components/settings/notifications-section";

const mocks = vi.hoisted(() => ({
  getLifecycleStatus: vi.fn(),
  getNativeNotificationPermission: vi.fn(),
  getNotificationHistory: vi.fn(),
  openNativeNotificationSettings: vi.fn(),
  patchSettings: vi.fn(),
  requestNativeNotificationPermission: vi.fn(),
  sendTestNotification: vi.fn(),
  stopNativeNotifications: vi.fn(),
  toastError: vi.fn(),
  toastSuccess: vi.fn(),
}));

vi.mock("@/lib/api/clients/lifecycle", () => ({ getLifecycleStatus: mocks.getLifecycleStatus }));

vi.mock("sonner", () => ({
  toast: {
    error: mocks.toastError,
    success: mocks.toastSuccess,
  },
}));

vi.mock("@/lib/api/clients/notifications", () => ({
  getNativeNotificationPermission: mocks.getNativeNotificationPermission,
  getNotificationHistory: mocks.getNotificationHistory,
  openNativeNotificationSettings: mocks.openNativeNotificationSettings,
  requestNativeNotificationPermission: mocks.requestNativeNotificationPermission,
  sendTestNotification: mocks.sendTestNotification,
  stopNativeNotifications: mocks.stopNativeNotifications,
}));

vi.mock("@/lib/api/clients/settings", () => ({
  patchSettings: mocks.patchSettings,
}));

function renderNotifications(enabled = false) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <NotificationsSection enabled={enabled} threshold={75} />
    </QueryClientProvider>
  );
}

describe("NotificationsSection", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getLifecycleStatus.mockResolvedValue({ nativeNotificationsSupported: true });
    mocks.getNativeNotificationPermission.mockResolvedValue({
      success: true,
      permission: "not_determined",
    });
    mocks.requestNativeNotificationPermission.mockResolvedValue({
      success: true,
      permission: "granted",
    });
    mocks.getNotificationHistory.mockResolvedValue({ notifications: [] });
    mocks.openNativeNotificationSettings.mockResolvedValue({ success: true });
    mocks.patchSettings.mockResolvedValue({
      notifications_enabled: "true",
    });
    mocks.stopNativeNotifications.mockResolvedValue({ success: true });
  });

  it("prepares native delivery before enabling notifications", async () => {
    renderNotifications();
    await waitFor(() => expect(screen.getByRole("switch", { name: "Enable job match notifications" }).hasAttribute("disabled")).toBe(false));
    expect(mocks.getNativeNotificationPermission).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("switch", { name: "Enable job match notifications" }));

    await waitFor(() => expect(mocks.patchSettings).toHaveBeenCalledWith({ notifications_enabled: true }));
    expect(mocks.requestNativeNotificationPermission).toHaveBeenCalledOnce();
  });

  it("keeps notifications disabled and offers settings when native permission is denied", async () => {
    mocks.requestNativeNotificationPermission.mockResolvedValue({
      success: true,
      permission: "denied",
    });

    renderNotifications();
    await waitFor(() => expect(screen.getByRole("switch", { name: "Enable job match notifications" }).hasAttribute("disabled")).toBe(false));
    fireEvent.click(screen.getByRole("switch", { name: "Enable job match notifications" }));

    expect(await screen.findByText("Notifications are blocked")).toBeTruthy();
    expect(mocks.patchSettings).not.toHaveBeenCalled();
    expect(mocks.toastError).toHaveBeenCalledWith(
      "Switchy is blocked from showing notifications. Allow it in System Settings."
    );

    fireEvent.click(screen.getByRole("button", { name: "Open Settings" }));
    await waitFor(() => expect(mocks.openNativeNotificationSettings).toHaveBeenCalledOnce());
  });

  it("disables a migrated opt-in when the host does not support notifications", async () => {
    mocks.getLifecycleStatus.mockResolvedValue({ nativeNotificationsSupported: false });
    renderNotifications(true);
    expect(await screen.findByText(/available only when Switchy runs on macOS/)).toBeTruthy();
    const toggle = screen.getByRole("switch", { name: "Enable job match notifications" });
    expect(toggle.hasAttribute("disabled")).toBe(true);
    expect(toggle.getAttribute("aria-checked")).toBe("false");
    expect(mocks.getNativeNotificationPermission).not.toHaveBeenCalled();
  });

  it("lets an existing opt-in finish native permission setup", async () => {
    renderNotifications(true);

    expect(await screen.findByText("Finish notification setup")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Allow" }));

    await waitFor(() => expect(mocks.requestNativeNotificationPermission).toHaveBeenCalledOnce());
    expect(mocks.patchSettings).toHaveBeenCalledWith({ notifications_enabled: true });
  });

  it("stops the native helper after disabling an existing opt-in", async () => {
    mocks.getNativeNotificationPermission.mockResolvedValue({
      success: true,
      permission: "granted",
    });
    mocks.patchSettings.mockResolvedValue({ notifications_enabled: "false" });
    renderNotifications(true);

    await waitFor(() => expect(mocks.getNativeNotificationPermission).toHaveBeenCalledOnce());
    fireEvent.click(screen.getByRole("switch", { name: "Enable job match notifications" }));

    await waitFor(() => expect(mocks.patchSettings).toHaveBeenCalledWith({
      notifications_enabled: false,
    }));
    expect(mocks.stopNativeNotifications).toHaveBeenCalledOnce();
  });

  it("sends a test only after native permission is granted", async () => {
    mocks.getNativeNotificationPermission.mockResolvedValue({
      success: true,
      permission: "granted",
    });
    mocks.sendTestNotification.mockResolvedValue({
      success: true,
      message: "Test notification sent",
    });
    renderNotifications(true);

    const sendButton = await screen.findByRole("button", { name: "Send test" });
    await waitFor(() => expect((sendButton as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(sendButton);

    await waitFor(() => expect(mocks.sendTestNotification).toHaveBeenCalledOnce());
    expect(mocks.toastSuccess).toHaveBeenCalledWith("Test notification sent");
  });

  it("warns about sound-only permission and disables the delivery test", async () => {
    mocks.getNativeNotificationPermission.mockResolvedValue({
      success: true, permission: "granted",
      presentation: { alerts: "disabled", sounds: "enabled", notificationCenter: "enabled", alertStyle: "none" },
    });
    renderNotifications(true);
    expect(await screen.findByText("Notification banners are off")).toBeTruthy();
    expect((screen.getByRole("button", { name: "Send test" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Open Settings" }));
    await waitFor(() => expect(mocks.openNativeNotificationSettings).toHaveBeenCalledOnce());
  });

  it("shows the persisted reason and destination of a recent alert", async () => {
    mocks.getNotificationHistory.mockResolvedValue({ notifications: [{
      id: "alert-id", title: "New profile match found", body: "Software Engineer at Acme · 88% match",
      status: "sent", lastError: null, createdAt: "2026-11-29T05:33:10.000Z", deliveredAt: "2026-11-29T05:33:10.000Z",
      path: "/jobs?notificationId=alert-id",
    }] });
    renderNotifications();
    fireEvent.click(screen.getByText("Advanced"));
    expect(await screen.findByText("Software Engineer at Acme · 88% match")).toBeTruthy();
    expect(screen.getByRole("link", { name: "New profile match found" }).getAttribute("href"))
      .toBe("/jobs?notificationId=alert-id");
    expect(screen.getByText(/Submitted to macOS ·/)).toBeTruthy();
  });
});
