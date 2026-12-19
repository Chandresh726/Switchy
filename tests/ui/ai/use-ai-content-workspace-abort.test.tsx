import { StrictMode } from "react";
import type { ReactNode } from "react";

import { QueryClientProvider } from "@tanstack/react-query";
import type { QueryClient } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { AIContentType } from "@/lib/ai/contracts";
import type { GeneratedContent } from "@/lib/ai/writing/types";
import { useAIContentWorkspace } from "@/lib/ai/writing/workspace/use-ai-content-workspace";
import { queryKeys } from "@/lib/query-keys";
import { createTestQueryClient } from "@test/helpers/ui-query";

const mocks = vi.hoisted(() => ({
  consumeAIContentStream: vi.fn(),
  getAIContent: vi.fn(),
  openAIContentStream: vi.fn(),
  recordAIVariantSignal: vi.fn(),
  saveAIContent: vi.fn(),
  toastError: vi.fn(),
  toastSuccess: vi.fn(),
}));

vi.mock("sonner", () => ({
  toast: { error: mocks.toastError, success: mocks.toastSuccess },
}));
vi.mock("@/lib/api/clients/ai", () => ({
  consumeAIContentStream: mocks.consumeAIContentStream,
  getAIContent: mocks.getAIContent,
  openAIContentStream: mocks.openAIContentStream,
  recordAIVariantSignal: mocks.recordAIVariantSignal,
  saveAIContent: mocks.saveAIContent,
}));

function createWrapper(queryClient: QueryClient, strict = false) {
  return function Wrapper({ children }: { children: ReactNode }) {
    const content = (
      <QueryClientProvider client={queryClient}>
        {children}
      </QueryClientProvider>
    );
    return strict ? <StrictMode>{content}</StrictMode> : content;
  };
}

function makeContent(jobId: number, type: AIContentType, variants: Array<{ id: number; variant: string }>): GeneratedContent {
  return {
    id: jobId * 10,
    jobId,
    type,
    content: variants[variants.length - 1]?.variant ?? "",
    currentVariantId: variants[variants.length - 1]?.id ?? null,
    createdAt: "2026-07-17T00:00:00.000Z",
    updatedAt: "2026-07-17T00:00:00.000Z",
    history: variants.map((item) => ({
      id: item.id,
      variant: item.variant,
      userPrompt: null,
      parentVariantId: null,
      aiRunId: null,
      source: "generated",
      selectedAt: null,
      copiedAt: null,
      discardedAt: null,
      editDistance: null,
      editDistanceRatio: null,
      createdAt: "2026-07-17T00:00:00.000Z",
    })),
  };
}

function renderWorkspace(options: { strict?: boolean } = {}) {
  const queryClient = createTestQueryClient();
  const invalidateSpy = vi.spyOn(queryClient, "invalidateQueries");
  const hook = renderHook(
    ({ contentType, jobId }: { contentType: AIContentType; jobId: number }) =>
      useAIContentWorkspace({ contentType, jobId }),
    {
      initialProps: { contentType: "referral" as AIContentType, jobId: 42 },
      wrapper: createWrapper(queryClient, options.strict),
    }
  );
  return { ...hook, invalidateSpy };
}

describe("useAIContentWorkspace stream lifecycle", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.recordAIVariantSignal.mockResolvedValue({ success: true });
  });

  it("aborts an active generation stream when the workspace unmounts", async () => {
    let requestSignal: AbortSignal | undefined;
    mocks.getAIContent.mockResolvedValue({ exists: false, content: null });
    mocks.openAIContentStream.mockImplementation((_input: unknown, signal: AbortSignal) => {
      requestSignal = signal;
      return new Promise<Response>(() => undefined);
    });

    const { unmount } = renderWorkspace();

    await waitFor(() => expect(mocks.openAIContentStream).toHaveBeenCalledTimes(1));
    expect(requestSignal?.aborted).toBe(false);

    unmount();
    expect(requestSignal?.aborted).toBe(true);
  });

  it("re-initializes and resets state when jobId or contentType changes", async () => {
    const first = makeContent(42, "referral", [{ id: 1, variant: "First draft" }]);
    const second = makeContent(43, "cover_letter", [{ id: 2, variant: "Second draft" }]);
    mocks.getAIContent
      .mockResolvedValueOnce({ exists: true, content: first })
      .mockResolvedValueOnce({ exists: true, content: second });

    const { result, rerender } = renderWorkspace();

    await waitFor(() => expect(result.current.currentContent).toBe("First draft"));
    rerender({ contentType: "cover_letter", jobId: 43 });

    await waitFor(() => expect(result.current.currentContent).toBe("Second draft"));
    expect(mocks.getAIContent).toHaveBeenNthCalledWith(1, 42, "referral");
    expect(mocks.getAIContent).toHaveBeenNthCalledWith(2, 43, "cover_letter");
  });

  it("invalidates AI history and usage caches after generation completes", async () => {
    const generated = makeContent(42, "referral", [{ id: 10, variant: "Generated draft" }]);
    mocks.getAIContent.mockResolvedValue({ exists: false, content: null });
    mocks.openAIContentStream.mockResolvedValue(new Response(""));
    mocks.consumeAIContentStream.mockResolvedValue({ content: generated, runId: "run-1" });

    const { result, invalidateSpy } = renderWorkspace();

    await waitFor(() => expect(result.current.currentContent).toBe("Generated draft"));
    for (const queryKey of [queryKeys.ai.history(), queryKeys.ai.contents(), queryKeys.ai.usages()]) {
      expect(invalidateSpy).toHaveBeenCalledWith({ queryKey });
    }
  });

  it("succeeds on discard even if follow-up selection telemetry fails", async () => {
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const saved = makeContent(42, "referral", [
      { id: 1, variant: "Variant 1" },
      { id: 2, variant: "Variant 2" },
    ]);
    mocks.getAIContent.mockResolvedValue({ exists: true, content: saved });
    mocks.recordAIVariantSignal
      .mockResolvedValueOnce({ success: true }) // initial_load selected
      .mockResolvedValueOnce({ success: true }) // discard
      .mockRejectedValueOnce(new Error("Telemetry timeout")); // follow-up selected

    const { result, invalidateSpy } = renderWorkspace();

    await waitFor(() => expect(result.current.currentContent).toBe("Variant 2"));
    await act(async () => { await result.current.discardCurrentVariant(); });

    expect(mocks.toastSuccess).toHaveBeenCalledWith("Variant marked as discarded");
    expect(mocks.toastError).not.toHaveBeenCalled();
    expect(result.current.currentContent).toBe("Variant 1");
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: queryKeys.ai.history() });
    consoleError.mockRestore();
  });

  it("keeps new workspace sending state and invalidates global caches when stale writes settle after switch", async () => {
    const first = makeContent(42, "referral", [{ id: 1, variant: "First draft" }]);
    const second = makeContent(43, "cover_letter", [{ id: 2, variant: "Second draft" }]);
    const firstStreamDone = Promise.withResolvers<{ content: GeneratedContent; runId: string }>();
    const secondStreamOpen = Promise.withResolvers<Response>();
    const saveDone = Promise.withResolvers<{ content: GeneratedContent }>();

    mocks.getAIContent
      .mockResolvedValueOnce({ exists: true, content: first })
      .mockResolvedValueOnce({ exists: true, content: second });
    mocks.openAIContentStream
      .mockResolvedValueOnce(new Response(""))
      .mockReturnValueOnce(secondStreamOpen.promise);
    mocks.consumeAIContentStream.mockReturnValueOnce(firstStreamDone.promise);
    mocks.saveAIContent.mockReturnValueOnce(saveDone.promise);

    const { result, rerender, invalidateSpy } = renderWorkspace();

    await waitFor(() => expect(result.current.currentContent).toBe("First draft"));

    act(() => { result.current.setModificationPrompt("Make it shorter"); });
    let staleSend!: Promise<void>;
    act(() => { staleSend = result.current.sendModification(); });
    await waitFor(() => expect(mocks.consumeAIContentStream).toHaveBeenCalledTimes(1));

    let staleSave!: Promise<void>;
    act(() => { staleSave = result.current.saveEdit(); });
    await waitFor(() => expect(mocks.saveAIContent).toHaveBeenCalledTimes(1));

    rerender({ contentType: "cover_letter", jobId: 43 });
    await waitFor(() => expect(result.current.currentContent).toBe("Second draft"));

    act(() => { result.current.setModificationPrompt("Polish intro"); });
    act(() => { void result.current.sendModification(); });
    await waitFor(() => expect(result.current.isSending).toBe(true));

    await act(async () => {
      firstStreamDone.resolve({
        content: makeContent(42, "referral", [{ id: 1, variant: "First draft" }, { id: 3, variant: "Stale update" }]),
        runId: "run-stale",
      });
      saveDone.resolve({
        content: makeContent(42, "referral", [{ id: 1, variant: "First draft" }, { id: 4, variant: "Stale save" }]),
      });
      await Promise.all([staleSend, staleSave]);
    });

    expect(result.current.isSending).toBe(true);
    expect(result.current.currentContent).toBe("Second draft");
    expect(mocks.toastSuccess).not.toHaveBeenCalled();
    for (const queryKey of [queryKeys.ai.history(), queryKeys.ai.contents(), queryKeys.ai.usages()]) {
      expect(invalidateSpy).toHaveBeenCalledWith({ queryKey });
    }
  });

  it("invalidates global caches without firing follow-up telemetry when discard completes after unmount", async () => {
    const discardDone = Promise.withResolvers<{ success: boolean }>();
    const saved = makeContent(42, "referral", [
      { id: 1, variant: "Variant 1" },
      { id: 2, variant: "Variant 2" },
    ]);
    mocks.getAIContent.mockResolvedValue({ exists: true, content: saved });
    mocks.recordAIVariantSignal
      .mockResolvedValueOnce({ success: true }) // initial_load selected
      .mockReturnValueOnce(discardDone.promise); // discard

    const { result, unmount, invalidateSpy } = renderWorkspace();

    await waitFor(() => expect(result.current.currentContent).toBe("Variant 2"));

    let pendingDiscard!: Promise<void>;
    act(() => { pendingDiscard = result.current.discardCurrentVariant(); });
    await waitFor(() => expect(mocks.recordAIVariantSignal).toHaveBeenCalledTimes(2));

    unmount();
    await act(async () => {
      discardDone.resolve({ success: true });
      await pendingDiscard;
    });

    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: queryKeys.ai.history() });
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: queryKeys.ai.contents() });
    expect(mocks.recordAIVariantSignal).toHaveBeenCalledTimes(2);
    expect(mocks.toastSuccess).not.toHaveBeenCalled();
  });

  it("initializes cleanly under React StrictMode", async () => {
    const generated = makeContent(42, "referral", [{ id: 10, variant: "StrictMode draft" }]);
    mocks.getAIContent.mockResolvedValue({ exists: false, content: null });
    mocks.openAIContentStream.mockImplementation((_input: unknown, signal: AbortSignal) =>
      signal.aborted
        ? Promise.reject(new DOMException("Aborted", "AbortError"))
        : Promise.resolve(new Response(""))
    );
    mocks.consumeAIContentStream.mockResolvedValue({ content: generated, runId: "run-strict" });

    const { result } = renderWorkspace({ strict: true });

    await waitFor(() => expect(result.current.isReady).toBe(true));
    expect(result.current.currentContent).toBe("StrictMode draft");
    expect(result.current.isContentLoading).toBe(false);
    expect(mocks.toastError).not.toHaveBeenCalled();
  });
});
