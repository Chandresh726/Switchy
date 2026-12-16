"use client";

import { useEffect, useState } from "react";

import { sendLifecycleHeartbeat } from "@/lib/api/clients/lifecycle";
import { APP_VERSION } from "@/lib/constants";
import { clearBrowserReconnect, UPDATE_REQUESTED_EVENT, updateWasRequested } from "@/lib/runtime/browser-update";

export const LifecycleListener = () => {
  const [updating, setUpdating] = useState(false);
  const [updated, setUpdated] = useState(false);
  useEffect(() => {
    if (process.env.NODE_ENV !== "production") return;
    const id = crypto.randomUUID();
    let disposed = false;
    let supported = true;
    let inFlight = false;
    let wakePending = false;
    let reconnectAttempts = 0;
    let reconnecting = false;
    let timer: ReturnType<typeof setTimeout>;
    const editedFields = new Set<HTMLElement>();
    const trackEdit = (event: Event) => {
      if (event.target instanceof HTMLElement && event.target.matches("input, textarea, select, [contenteditable]")) {
        editedFields.add(event.target);
      }
    };
    const heartbeat = async () => {
      if (inFlight || disposed) return;
      inFlight = true;
      try {
        const result = await sendLifecycleHeartbeat(id);
        if (disposed) return;
        supported = result.supported !== false;
        reconnecting = result.updating;
        setUpdating(result.updating);
        if (supported && result.version !== APP_VERSION && !result.updating) {
          const requested = updateWasRequested();
          clearBrowserReconnect();
          for (const field of editedFields) {
            if (!field.isConnected) editedFields.delete(field);
          }
          // An idle tab can reconnect immediately. Don't discard local edits
          // just because the server upgraded while the tab was open.
          if (requested || (!editedFields.size && !document.querySelector('[role="dialog"], dialog[open]'))) {
            window.location.reload();
          } else setUpdated(true);
        }
      } catch {
        if (!disposed && updateWasRequested()) setUpdating(true);
      } finally {
        inFlight = false;
        const delay = wakePending ? 0 : (reconnecting || updateWasRequested())
          ? Math.min(1000 * 2 ** Math.min(reconnectAttempts++, 3), 5000) : 30_000;
        wakePending = false;
        if (!disposed && supported) timer = setTimeout(() => void heartbeat(), delay);
      }
    };
    const wake = () => {
      if (disposed || !supported) return;
      reconnectAttempts = 0;
      clearTimeout(timer);
      if (inFlight) wakePending = true;
      else void heartbeat();
    };
    document.addEventListener("input", trackEdit);
    document.addEventListener("change", trackEdit);
    window.addEventListener(UPDATE_REQUESTED_EVENT, wake);
    window.addEventListener("online", wake);
    void heartbeat();
    return () => {
      disposed = true;
      clearTimeout(timer);
      document.removeEventListener("input", trackEdit);
      document.removeEventListener("change", trackEdit);
      window.removeEventListener(UPDATE_REQUESTED_EVENT, wake);
      window.removeEventListener("online", wake);
    };
  }, []);
  if (!updating && !updated) return null;
  return (
    <div role="status" className="fixed inset-x-0 top-0 z-50 bg-primary px-4 py-3 text-center text-sm text-primary-foreground">
      {updating ? "Switchy is updating. This page will reconnect automatically." : (
        <>Switchy was updated. <button type="button" className="underline" onClick={() => window.location.reload()}>Reload when ready</button></>
      )}
    </div>
  );
};
