import { describe, expect, it } from "vitest";

import {
  isLinkedInProfileUrl,
  normalizeCompanyName,
  normalizeLinkedInProfileUrl,
  parseConnectedOn,
} from "@/lib/people/normalize";
import { isRecruiterPosition } from "@/lib/people/position";
import {
  applyConnectionPlaceholder,
  CONNECTION_FIRST_NAME_PLACEHOLDER,
} from "@/lib/people/referral-template";

describe("people utilities", () => {
  it("normalizes company names, linkedin urls, and connected dates", () => {
    expect(normalizeCompanyName("Acme, Inc.")).toBe("acme");
    expect(normalizeCompanyName("Beta   Labs   LLC")).toBe("beta labs");
    expect(normalizeLinkedInProfileUrl("https://www.linkedin.com/in/Jane-Doe/?trk=abc")).toBe(
      "https://www.linkedin.com/in/jane-doe"
    );
    expect(normalizeLinkedInProfileUrl("https://example.com/user")).toBeNull();
    expect(parseConnectedOn("2024-03-12")).not.toBeNull();
    expect(isLinkedInProfileUrl("https://www.linkedin.com/in/john-doe")).toBe(true);
    expect(isLinkedInProfileUrl("https://google.com")).toBe(false);
  });

  it("identifies recruiter-like titles", () => {
    expect(isRecruiterPosition("Senior Talent Acquisition Partner")).toBe(true);
    expect(isRecruiterPosition("Technical Recruiter")).toBe(true);
    expect(isRecruiterPosition("Software Engineer")).toBe(false);
    expect(isRecruiterPosition(null)).toBe(false);
  });

  it("applies connection placeholders in referral templates", () => {
    expect(applyConnectionPlaceholder(`Hi ${CONNECTION_FIRST_NAME_PLACEHOLDER},\nCan you refer me?`, "Jane"))
      .toContain("Hi Jane");
    expect(applyConnectionPlaceholder(`Hello ${CONNECTION_FIRST_NAME_PLACEHOLDER}`, ""))
      .toContain("there");
    expect(applyConnectionPlaceholder("Would you be open to referring me?", "Alex").startsWith("Hi Alex"))
      .toBe(true);
  });
});
