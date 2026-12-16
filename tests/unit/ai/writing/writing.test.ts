import { describe, expect, it } from "vitest";

import { AIError } from "@/lib/ai/shared/errors";
import { preserveWritingGenerationError } from "@/lib/ai/writing/errors";
import type { HistoryVariant } from "@/lib/ai/writing/types";
import { isValidWritingOutput } from "@/lib/ai/writing/validation";
import {
  getContentTypeLabel,
  getWorkspacePath,
  getWorkspacePathWithVariant,
} from "@/lib/ai/writing/workspace/routes";
import {
  selectAdjacentVariantIndex,
  selectInitialVariantIndex,
} from "@/lib/ai/writing/workspace/variants";

const coverLetter = Array.from({ length: 40 }, (_, index) => `word${index}`).join(" ");

function variant(id: number, discardedAt: string | null): HistoryVariant {
  return {
    id,
    variant: `draft ${id}`,
    userPrompt: null,
    parentVariantId: null,
    aiRunId: null,
    source: "generated",
    selectedAt: null,
    copiedAt: null,
    discardedAt,
    editDistance: null,
    editDistanceRatio: null,
    createdAt: new Date(id).toISOString(),
  };
}

describe("writing error compatibility", () => {
  it("preserves the established public message for exhausted quality retries", () => {
    const normalized = preserveWritingGenerationError(
      new AIError({
        type: "generation_failed",
        message: "Generated output failed the capability quality gate",
      })
    );

    expect(normalized).toMatchObject({
      type: "quality_gate",
      message: "Generated content quality was too low. Please try again.",
      retryable: false,
    });
  });

  it("does not rewrite unrelated provider failures", () => {
    const original = new Error("provider unavailable");
    expect(preserveWritingGenerationError(original)).toBe(original);
  });
});

describe("writing output validation", () => {
  it("accepts grounded Markdown with an allowlisted link", () => {
    const link = "https://example.com/jobs/1";
    expect(isValidWritingOutput({
      type: "cover_letter",
      text: `${coverLetter} [${link}](${link})`,
      profileName: "Candidate",
      allowedLinks: [link],
    })).toBe(true);
  });

  it("rejects invented links, disallowed Markdown, and unexpected placeholders", () => {
    expect(isValidWritingOutput({
      type: "cover_letter",
      text: `${coverLetter} https://evil.example/collect`,
      profileName: "Candidate",
      allowedLinks: ["https://example.com/jobs/1"],
    })).toBe(false);
    expect(isValidWritingOutput({
      type: "cover_letter",
      text: `# Heading\n${coverLetter}`,
      profileName: "Candidate",
      allowedLinks: [],
    })).toBe(false);
    expect(isValidWritingOutput({
      type: "cover_letter",
      text: `${coverLetter} {{candidate_name}}`,
      profileName: "Candidate",
      allowedLinks: [],
    })).toBe(false);
    expect(isValidWritingOutput({
      type: "cover_letter",
      text: `${coverLetter} [contact](mailto:invented@example.com)`,
      profileName: "Candidate",
      allowedLinks: [],
    })).toBe(false);
    expect(isValidWritingOutput({
      type: "cover_letter",
      text: `${coverLetter} [site](/invented)`,
      profileName: "Candidate",
      allowedLinks: [],
    })).toBe(false);
  });

  it("requires the connection placeholder and first-person recruiter perspective", () => {
    const valid = "Hi {{connection_first_name}}, I applied for this role and would appreciate a quick review of my application. Thank you for your time.";
    expect(isValidWritingOutput({
      type: "recruiter_follow_up",
      text: valid,
      profileName: "Candidate",
      allowedLinks: [],
    })).toBe(true);
    expect(isValidWritingOutput({
      type: "recruiter_follow_up",
      text: "The candidate applied for this role and would appreciate a quick review of the application. Thank you for your time and consideration.",
      profileName: "Candidate",
      allowedLinks: [],
    })).toBe(false);
  });
});

describe("writing workspace routes and variant selection", () => {
  it("returns type-specific workspace paths, variant links, and labels", () => {
    expect(getWorkspacePath(10, "referral")).toBe("/jobs/10/referral-send");
    expect(getWorkspacePath(10, "cover_letter")).toBe("/jobs/10/cover-letter");
    expect(getWorkspacePath(10, "recruiter_follow_up")).toBe("/jobs/10/recruiter-follow-up");
    expect(getWorkspacePathWithVariant(15, "referral", 99)).toBe("/jobs/15/referral-send?variantId=99");
    expect(getWorkspacePathWithVariant(15, "cover_letter")).toBe("/jobs/15/cover-letter");
    expect(getContentTypeLabel("referral")).toBe("Referral Message");
    expect(getContentTypeLabel("cover_letter")).toBe("Cover Letter");
    expect(getContentTypeLabel("recruiter_follow_up")).toBe("Recruiter Follow-up");
  });

  it("selects newest non-discarded variants and skips discarded ones on navigation", () => {
    expect(selectInitialVariantIndex([
      variant(1, null),
      variant(2, null),
      variant(3, new Date().toISOString()),
    ])).toBe(1);

    const allDiscarded = [
      variant(1, new Date().toISOString()),
      variant(2, new Date().toISOString()),
    ];
    expect(selectInitialVariantIndex(allDiscarded, 1)).toBe(0);
    expect(selectInitialVariantIndex(allDiscarded)).toBe(1);

    const history = [variant(1, null), variant(2, new Date().toISOString()), variant(3, null)];
    expect(selectAdjacentVariantIndex(history, 0, "next")).toBe(2);
    expect(selectAdjacentVariantIndex(history, 2, "prev")).toBe(0);
    expect(selectAdjacentVariantIndex(history, 1, "next")).toBe(0);
  });
});
