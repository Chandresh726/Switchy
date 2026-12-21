"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";

import type { AIContentType } from "@/lib/ai/contracts";
import {
  consumeAIContentStream,
  getAIContent,
  openAIContentStream,
  recordAIVariantSignal,
  saveAIContent,
} from "@/lib/api/clients/ai";
import { canonicalizeMarkdown } from "@/lib/ai/writing/rich-text";
import type { GeneratedContent } from "@/lib/ai/writing/types";
import { getApiErrorMessage } from "@/lib/api/error-presentation";
import {
  selectAdjacentVariantIndex,
  selectInitialVariantIndex,
} from "@/lib/ai/writing/workspace/variants";
import { cacheOwnership } from "@/lib/query-keys";

interface UseAIContentWorkspaceOptions {
  contentType: AIContentType;
  enabled?: boolean;
  jobId: number;
  requestedVariantId?: number;
}

interface UseAIContentWorkspaceResult {
  content: GeneratedContent | null;
  contentStatusText: string | null;
  currentContent: string;
  currentVariantIndex: number;
  currentVariantPrompt: string | null;
  hasChanges: boolean;
  isContentLoading: boolean;
  isDiscarding: boolean;
  isReady: boolean;
  isSaving: boolean;
  isSending: boolean;
  modificationPrompt: string;
  setEditedContent: (value: string) => void;
  setModificationPrompt: (value: string) => void;
  navigateVariant: (direction: "prev" | "next") => void;
  discardCurrentVariant: () => Promise<void>;
  recordCurrentVariantCopied: () => Promise<void>;
  saveEdit: () => Promise<void>;
  sendModification: () => Promise<void>;
  resetChanges: () => void;
}

export function useAIContentWorkspace({
  contentType,
  enabled = true,
  jobId,
  requestedVariantId = 0,
}: UseAIContentWorkspaceOptions): UseAIContentWorkspaceResult {
  const queryClient = useQueryClient();
  const workspaceKey = `${jobId}:${contentType}`;
  const bootstrapInFlightRef = useRef(false);
  const generateInFlightRef = useRef(false);
  const generationAbortRef = useRef<AbortController | null>(null);
  const initializedKeyRef = useRef<string | null>(null);
  const workspaceSessionRef = useRef(0);
  const [activeWorkspaceKey, setActiveWorkspaceKey] = useState(workspaceKey);
  const [content, setContent] = useState<GeneratedContent | null>(null);
  const [currentVariantIndex, setCurrentVariantIndex] = useState(0);
  const [editedContent, setEditedContent] = useState("");
  const [originalContent, setOriginalContent] = useState("");
  const [modificationPrompt, setModificationPrompt] = useState("");
  const [streamingContent, setStreamingContent] = useState<string | null>(null);

  const [isContentLoading, setIsContentLoading] = useState(false);
  const [isDiscarding, setIsDiscarding] = useState(false);
  const [isSending, setIsSending] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [isReady, setIsReady] = useState(false);

  if (activeWorkspaceKey !== workspaceKey) {
    setActiveWorkspaceKey(workspaceKey);
    setContent(null);
    setCurrentVariantIndex(0);
    setEditedContent("");
    setOriginalContent("");
    setModificationPrompt("");
    setStreamingContent(null);
    setIsContentLoading(false);
    setIsDiscarding(false);
    setIsSending(false);
    setIsSaving(false);
    setIsReady(false);
  }

  const hasChanges =
    canonicalizeMarkdown(editedContent || "") !== canonicalizeMarkdown(originalContent || "");

  const selectVariantByIndex = useCallback(
    (index: number, nextContent?: GeneratedContent | null) => {
      const source = nextContent || content;
      if (!source || source.history.length === 0) return;

      const safeIndex = Math.min(Math.max(index, 0), source.history.length - 1);
      const variantText = source.history[safeIndex]?.variant || source.content;

      setCurrentVariantIndex(safeIndex);
      setEditedContent(variantText);
      setOriginalContent(variantText);
    },
    [content]
  );

  const recordVariantSignal = useCallback(async (
    variantId: number,
    action: "selected" | "copied" | "discarded",
    source: "initial_load" | "navigation" | "copy" | "discard"
  ) => {
    await recordAIVariantSignal(variantId, action, source);
  }, []);

  const generateContent = useCallback(
    async (userPrompt?: string) => {
      if (!enabled) return;
      if (generateInFlightRef.current) return;
      const session = workspaceSessionRef.current;
      generateInFlightRef.current = true;
      setIsContentLoading(true);
      const abortController = new AbortController();
      generationAbortRef.current = abortController;

      try {
        const parentVariantId = userPrompt
          ? content?.history[currentVariantIndex]?.id ?? null
          : null;
        const res = await openAIContentStream({
            jobId,
            type: contentType,
            userPrompt: userPrompt || null,
            parentVariantId,
        }, abortController.signal);

        let accumulated = "";
        const data = await consumeAIContentStream(res, (delta) => {
          if (workspaceSessionRef.current !== session) return;
          accumulated += delta;
          setStreamingContent(accumulated);
        });
        void cacheOwnership.aiContentMutation(queryClient, { affectsUsage: true });
        if (workspaceSessionRef.current !== session) return;
        const nextContent = data.content;

        setContent(nextContent);
        initializedKeyRef.current = workspaceKey;
        setIsReady(true);
        selectVariantByIndex(nextContent.history.length - 1, nextContent);
      } catch (error) {
        if (abortController.signal.aborted || workspaceSessionRef.current !== session) return;
        console.error("Generation error:", error);
        toast.error(getApiErrorMessage(error, "Failed to generate content"));
      } finally {
        if (workspaceSessionRef.current === session) {
          setIsContentLoading(false);
          setStreamingContent(null);
          generateInFlightRef.current = false;
        }
        if (generationAbortRef.current === abortController) generationAbortRef.current = null;
      }
    },
    [content, contentType, currentVariantIndex, enabled, jobId, queryClient, selectVariantByIndex, workspaceKey]
  );

  useEffect(() => {
    initializedKeyRef.current = null;
    return () => {
      workspaceSessionRef.current += 1;
      generationAbortRef.current?.abort();
      generationAbortRef.current = null;
      bootstrapInFlightRef.current = false;
      generateInFlightRef.current = false;
    };
  }, [workspaceKey]);

  const checkExistingContent = useCallback(async () => {
    if (!enabled) return;
    if (bootstrapInFlightRef.current) return;
    const session = workspaceSessionRef.current;
    bootstrapInFlightRef.current = true;
    setIsContentLoading(true);

    try {
      const data = await getAIContent(jobId, contentType);
      if (workspaceSessionRef.current !== session) return;

      if (data.exists && data.content) {
        const nextContent = data.content;
        setContent(nextContent);

        const targetIndex = selectInitialVariantIndex(
          nextContent.history,
          requestedVariantId
        );

        selectVariantByIndex(targetIndex, nextContent);
        const selectedVariantId = nextContent.history[targetIndex]?.id;
        if (selectedVariantId) {
          void recordVariantSignal(selectedVariantId, "selected", "initial_load").catch((error) => {
            console.error("Failed to record selected variant:", error);
          });
        }
        initializedKeyRef.current = workspaceKey;
        setIsReady(true);
        return;
      }

      await generateContent();
    } catch (error) {
      if (workspaceSessionRef.current !== session) return;
      console.error("Failed to load existing AI content:", error);
      toast.error(getApiErrorMessage(error, "Failed to load saved content"));
    } finally {
      if (workspaceSessionRef.current === session) {
        setIsContentLoading(false);
        bootstrapInFlightRef.current = false;
      }
    }
  }, [
    contentType,
    enabled,
    generateContent,
    jobId,
    recordVariantSignal,
    requestedVariantId,
    selectVariantByIndex,
    workspaceKey,
  ]);

  useEffect(() => {
    if (!enabled || !Number.isFinite(jobId) || initializedKeyRef.current === workspaceKey) return;
    void checkExistingContent();
  }, [checkExistingContent, enabled, jobId, workspaceKey]);

  const saveEdit = useCallback(async () => {
    if (!content || !editedContent.trim()) return;
    const session = workspaceSessionRef.current;

    setIsSaving(true);
    try {
      const data = await saveAIContent(content.id, {
          content: editedContent,
          userPrompt: "Manual edit",
          parentVariantId: content.history[currentVariantIndex]?.id ?? null,
      });
      void cacheOwnership.aiContentMutation(queryClient);
      if (workspaceSessionRef.current !== session) return;
      const nextContent = data.content;
      setContent(nextContent);
      selectVariantByIndex(nextContent.history.length - 1, nextContent);
      toast.success("Saved as new variant");
    } catch (error) {
      if (workspaceSessionRef.current !== session) return;
      console.error("Save error:", error);
      toast.error(getApiErrorMessage(error, "Failed to save variant"));
    } finally {
      if (workspaceSessionRef.current === session) {
        setIsSaving(false);
      }
    }
  }, [content, currentVariantIndex, editedContent, queryClient, selectVariantByIndex]);

  const sendModification = useCallback(async () => {
    if (!modificationPrompt.trim()) return;
    if (hasChanges) {
      toast.error("Save or cancel your manual edits before asking AI for changes");
      return;
    }
    const session = workspaceSessionRef.current;
    const prompt = modificationPrompt.trim();

    setModificationPrompt("");
    setIsSending(true);
    try {
      await generateContent(prompt);
    } finally {
      if (workspaceSessionRef.current === session) {
        setIsSending(false);
      }
    }
  }, [generateContent, hasChanges, modificationPrompt]);

  const navigateVariant = useCallback(
    (direction: "prev" | "next") => {
      if (!content || content.history.length === 0) return;
      if (isDiscarding) return;
      if (hasChanges) {
        toast.error("Save or cancel your manual edits before changing variants");
        return;
      }
      const nextIndex = selectAdjacentVariantIndex(
        content.history,
        currentVariantIndex,
        direction
      );

      selectVariantByIndex(nextIndex);
      const nextVariantId = content.history[nextIndex]?.id;
      if (nextVariantId) {
        void recordVariantSignal(nextVariantId, "selected", "navigation").catch((error) => {
          console.error("Failed to record selected variant:", error);
        });
      }
    },
    [
      content,
      currentVariantIndex,
      hasChanges,
      isDiscarding,
      recordVariantSignal,
      selectVariantByIndex,
    ]
  );

  const recordCurrentVariantCopied = useCallback(async () => {
    if (hasChanges) {
      throw new Error("Save or cancel manual edits before copying");
    }
    const variantId = content?.history[currentVariantIndex]?.id;
    if (variantId) await recordVariantSignal(variantId, "copied", "copy");
  }, [content, currentVariantIndex, hasChanges, recordVariantSignal]);

  const discardCurrentVariant = useCallback(async () => {
    const variantId = content?.history[currentVariantIndex]?.id;
    if (!variantId || !content || content.history.length < 2) return;
    if (hasChanges) {
      toast.error("Save or cancel your manual edits before discarding a variant");
      return;
    }
    const session = workspaceSessionRef.current;
    setIsDiscarding(true);
    try {
      await recordVariantSignal(variantId, "discarded", "discard");
      void cacheOwnership.aiContentMutation(queryClient);
      if (workspaceSessionRef.current !== session) return;
      const discardedAt = new Date().toISOString();
      const nextContent = {
        ...content,
        history: content.history.map((item) => item.id === variantId
          ? { ...item, discardedAt }
          : item),
      };
      const nextIndex = selectAdjacentVariantIndex(
        nextContent.history,
        currentVariantIndex,
        "prev"
      );
      setContent(nextContent);
      selectVariantByIndex(nextIndex, nextContent);
      const nextVariantId = nextContent.history[nextIndex]?.id;
      if (nextVariantId) {
        void recordVariantSignal(nextVariantId, "selected", "navigation").catch((error) => {
          console.error("Failed to record selected variant:", error);
        });
      }
      toast.success("Variant marked as discarded");
    } catch (error) {
      if (workspaceSessionRef.current !== session) return;
      console.error("Failed to discard writing variant:", error);
      toast.error(getApiErrorMessage(error, "Failed to discard variant"));
    } finally {
      if (workspaceSessionRef.current === session) {
        setIsDiscarding(false);
      }
    }
  }, [content, currentVariantIndex, hasChanges, queryClient, recordVariantSignal, selectVariantByIndex]);

  const currentVariantPrompt = content?.history[currentVariantIndex]?.userPrompt || null;

  const currentContent = useMemo(() => {
    if (streamingContent !== null) return streamingContent;
    if (hasChanges) return editedContent;
    return content?.history[currentVariantIndex]?.variant || content?.content || "";
  }, [content, currentVariantIndex, editedContent, hasChanges, streamingContent]);

  const contentStatusText = isSaving
    ? "Saving variant..."
    : isSending
      ? "Generating update..."
      : isContentLoading
        ? "Updating content..."
        : null;

  const resetChanges = useCallback(() => {
    setEditedContent(originalContent);
  }, [originalContent]);

  return {
    content,
    contentStatusText,
    currentContent,
    currentVariantIndex,
    currentVariantPrompt,
    hasChanges,
    isContentLoading,
    isDiscarding,
    isReady,
    isSaving,
    isSending,
    modificationPrompt,
    navigateVariant,
    discardCurrentVariant,
    recordCurrentVariantCopied,
    resetChanges,
    saveEdit,
    sendModification,
    setEditedContent,
    setModificationPrompt,
  };
}
