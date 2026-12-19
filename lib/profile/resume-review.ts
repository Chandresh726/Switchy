import type { ResumeData } from "@/lib/ai/resume/contracts";
import {
  resumeEducationApplyItemSchema,
  resumeExperienceApplyItemSchema,
  resumeSkillApplyItemSchema,
} from "@/lib/api/contracts/profile";
import type {
  Experience,
  ProfileResponse,
  Skill,
} from "@/lib/api/contracts/profile";

interface ResumeProfileDraft {
  name: string;
  email: string;
  phone: string;
  location: string;
  linkedinUrl: string;
  githubUrl: string;
  portfolioUrl: string;
  summary: string;
}

export interface ResumeSkillInput {
  name: string;
  category?: string | null;
}

export interface ResumeExperienceInput {
  company: string;
  title: string;
  location?: string | null;
  startDate: string;
  endDate?: string | null;
  description?: string | null;
  highlights?: string[] | null;
}

export interface ResumeEducationInput {
  institution: string;
  degree: string;
  field?: string | null;
  startDate?: string | null;
  endDate?: string | null;
  gpa?: string | null;
  honors?: string | null;
}

interface ResumeReviewChange<TValue> {
  key: string;
  kind: "add" | "update";
  currentId: number | null;
  value: TValue;
  changedFields: string[];
}

export interface ResumeSectionReview<TValue> {
  changes: ResumeReviewChange<TValue>[];
  unchangedCount: number;
  duplicateCount: number;
  invalidCount: number;
}

interface ResumeProfileReview {
  proposed: ResumeProfileDraft;
  changedFields: string[];
}

export interface ResumeReview {
  profile: ResumeProfileReview;
  skills: ResumeSectionReview<ResumeSkillInput>;
  experience: ResumeSectionReview<ResumeExperienceInput>;
  education: ResumeSectionReview<ResumeEducationInput>;
}

type FieldLabel<TValue> = { key: keyof TValue; label: string };

const PROFILE_FIELDS: Array<FieldLabel<ResumeProfileDraft>> = [
  { key: "name", label: "Full name" },
  { key: "email", label: "Email" },
  { key: "phone", label: "Phone" },
  { key: "location", label: "Location" },
  { key: "linkedinUrl", label: "LinkedIn URL" },
  { key: "githubUrl", label: "GitHub URL" },
  { key: "portfolioUrl", label: "Portfolio URL" },
  { key: "summary", label: "Professional summary" },
];

const EXPERIENCE_FIELDS: Array<FieldLabel<ResumeExperienceInput>> = [
  { key: "company", label: "Company" },
  { key: "title", label: "Job title" },
  { key: "location", label: "Location" },
  { key: "startDate", label: "Start date" },
  { key: "endDate", label: "End date" },
  { key: "description", label: "Description" },
  { key: "highlights", label: "Highlights" },
];

const EDUCATION_FIELDS: Array<FieldLabel<ResumeEducationInput>> = [
  { key: "institution", label: "Institution" },
  { key: "degree", label: "Degree" },
  { key: "field", label: "Field" },
  { key: "startDate", label: "Start date" },
  { key: "endDate", label: "End date" },
  { key: "gpa", label: "GPA" },
  { key: "honors", label: "Honors" },
];

const MONTH_NUMBERS: Record<string, string> = {
  jan: "01", feb: "02", mar: "03", apr: "04", may: "05", jun: "06",
  jul: "07", aug: "08", sep: "09", oct: "10", nov: "11", dec: "12",
};

const cleanText = (value: string | null | undefined): string => value?.trim() ?? "";
const cleanNullable = (value: string | null | undefined): string | null => cleanText(value) || null;
const identityPart = (value: string | null | undefined): string =>
  cleanText(value).toLocaleLowerCase("en-US").replace(/\s+/g, " ");
const valuesMatch = (left: string | null | undefined, right: string | null | undefined): boolean =>
  cleanText(left) === cleanText(right);

function dateIdentityPart(value: string | null | undefined): string {
  const normalized = identityPart(value).replace(/[,/]/g, " ");
  const numericMatch = normalized.match(/^(\d{4})[-\s](\d{1,2})$/);
  if (numericMatch) {
    const month = Number(numericMatch[2]);
    if (month >= 1 && month <= 12) {
      return `${numericMatch[1]}-${String(month).padStart(2, "0")}`;
    }
  }

  const monthYearMatch = normalized.match(/^([a-z]{3})[a-z]*\s+(\d{4})$/);
  if (monthYearMatch && MONTH_NUMBERS[monthYearMatch[1]]) {
    return `${monthYearMatch[2]}-${MONTH_NUMBERS[monthYearMatch[1]]}`;
  }

  const yearMonthMatch = normalized.match(/^(\d{4})\s+([a-z]{3})[a-z]*$/);
  if (yearMonthMatch && MONTH_NUMBERS[yearMonthMatch[2]]) {
    return `${yearMonthMatch[1]}-${MONTH_NUMBERS[yearMonthMatch[2]]}`;
  }

  return normalized;
}

function parseHighlights(value: string | null | undefined): string[] | null {
  if (!value) return null;
  try {
    const parsed: unknown = JSON.parse(value);
    return Array.isArray(parsed)
      ? parsed.filter((item): item is string => typeof item === "string")
      : null;
  } catch {
    return null;
  }
}

function changedFieldLabels<TValue extends object>(
  current: TValue,
  proposed: TValue,
  fields: Array<FieldLabel<TValue>>
): string[] {
  return fields
    .filter(({ key }) => JSON.stringify(current[key] ?? null) !== JSON.stringify(proposed[key] ?? null))
    .map(({ label }) => label);
}

function buildSectionReview<TCurrent extends { id: number }, TInput, TParsed>(
  currentItems: TCurrent[],
  extractedItems: TInput[],
  options: {
    keyForCurrent: (item: TCurrent) => string;
    prepare: (item: TInput, currentByKey: Map<string, TCurrent>) => {
      key: string;
      current: TCurrent | undefined;
      proposed: unknown;
    } | null;
    parse: (proposed: unknown) => { success: true; data: TParsed } | { success: false };
    diff: (current: TCurrent, parsed: TParsed) => string[];
  }
): ResumeSectionReview<TParsed> {
  const currentByKey = new Map<string, TCurrent>();
  for (const item of currentItems) {
    const key = options.keyForCurrent(item);
    if (key && !currentByKey.has(key)) currentByKey.set(key, item);
  }

  const seen = new Set<string>();
  const changes: ResumeReviewChange<TParsed>[] = [];
  let unchangedCount = 0;
  let duplicateCount = 0;
  let invalidCount = 0;

  for (const extracted of extractedItems) {
    const prepared = options.prepare(extracted, currentByKey);
    if (!prepared) {
      invalidCount += 1;
      continue;
    }

    const parsed = options.parse(prepared.proposed);
    if (!parsed.success) {
      invalidCount += 1;
      continue;
    }
    if (seen.has(prepared.key)) {
      duplicateCount += 1;
      continue;
    }
    seen.add(prepared.key);

    if (!prepared.current) {
      changes.push({
        key: prepared.key,
        kind: "add",
        currentId: null,
        value: parsed.data,
        changedFields: [],
      });
      continue;
    }

    const changedFields = options.diff(prepared.current, parsed.data);
    if (changedFields.length === 0) {
      unchangedCount += 1;
      continue;
    }

    changes.push({
      key: prepared.key,
      kind: "update",
      currentId: prepared.current.id,
      value: parsed.data,
      changedFields,
    });
  }

  return { changes, unchangedCount, duplicateCount, invalidCount };
}

function buildResumeProfileReview(
  profile: NonNullable<ProfileResponse>,
  resume: ResumeData
): ResumeProfileReview {
  const current: ResumeProfileDraft = {
    name: profile.name,
    email: profile.email ?? "",
    phone: profile.phone ?? "",
    location: profile.location ?? "",
    linkedinUrl: profile.linkedinUrl ?? "",
    githubUrl: profile.githubUrl ?? "",
    portfolioUrl: profile.portfolioUrl ?? "",
    summary: profile.summary ?? "",
  };
  const proposed = { ...current };

  for (const { key } of PROFILE_FIELDS) {
    const extractedValue = cleanText(resume[key]);
    if (extractedValue) proposed[key] = extractedValue;
  }

  return {
    proposed,
    changedFields: PROFILE_FIELDS
      .filter(({ key }) => !valuesMatch(current[key], proposed[key]))
      .map(({ label }) => label),
  };
}

export function buildSkillsResumeReview(
  currentSkills: Skill[],
  extractedSkills: ResumeSkillInput[]
): ResumeSectionReview<ResumeSkillInput> {
  return buildSectionReview(currentSkills, extractedSkills, {
    keyForCurrent: (skill) => identityPart(skill.name),
    prepare: (extracted, currentByKey) => {
      const name = cleanText(extracted.name);
      const key = identityPart(name);
      if (!key) return null;
      const current = currentByKey.get(key);
      return {
        key,
        current,
        proposed: { name, category: cleanText(extracted.category) || current?.category || "other" },
      };
    },
    parse: (proposed) => resumeSkillApplyItemSchema.safeParse(proposed),
    diff: (current, parsed) => [
      ...(!valuesMatch(current.name, parsed.name) ? ["Name"] : []),
      ...(!valuesMatch(current.category, parsed.category) ? ["Category"] : []),
    ],
  });
}

export function buildExperienceResumeReview(
  currentExperience: Experience[],
  extractedExperience: ResumeExperienceInput[]
): ResumeSectionReview<ResumeExperienceInput> {
  const keyFor = (company: string, title: string, startDate: string) =>
    [identityPart(company), identityPart(title), dateIdentityPart(startDate)].join("|");

  return buildSectionReview(currentExperience, extractedExperience, {
    keyForCurrent: (item) => keyFor(item.company, item.title, item.startDate),
    prepare: (extracted, currentByKey) => {
      const company = cleanText(extracted.company);
      const title = cleanText(extracted.title);
      const startDate = cleanText(extracted.startDate);
      if (!company || !title || !startDate) return null;

      const key = keyFor(company, title, startDate);
      const current = currentByKey.get(key);
      const extractedHighlights = extracted.highlights?.map(cleanText).filter(Boolean) ?? [];
      const extractedDescription = cleanText(extracted.description) || extractedHighlights.join("\n");
      return {
        key,
        current,
        proposed: {
          company,
          title,
          location: cleanNullable(extracted.location) ?? (current ? current.location : null),
          startDate,
          endDate: cleanNullable(extracted.endDate),
          description: extractedDescription || (current ? current.description : null),
          highlights: extractedHighlights.length > 0
            ? extractedHighlights
            : parseHighlights(current?.highlights),
        },
      };
    },
    parse: (proposed) => resumeExperienceApplyItemSchema.safeParse(proposed),
    diff: (current, parsed) => changedFieldLabels(
      {
        company: current.company,
        title: current.title,
        location: current.location,
        startDate: current.startDate,
        endDate: current.endDate,
        description: current.description,
        highlights: parseHighlights(current.highlights),
      },
      parsed,
      EXPERIENCE_FIELDS
    ),
  });
}

export function buildEducationResumeReview(
  currentEducation: Array<{
    id: number;
    profileId: number;
    institution: string;
    degree: string;
    field: string | null;
    startDate: string | null;
    endDate: string | null;
    gpa: string | null;
    honors: string | null;
  }>,
  extractedEducation: ResumeEducationInput[]
): ResumeSectionReview<ResumeEducationInput> {
  const keyFor = (institution: string, degree: string) =>
    [institution, degree].map(identityPart).join("|");
  const normalizeCurrent = (current: (typeof currentEducation)[number]): ResumeEducationInput => ({
    institution: current.institution,
    degree: current.degree,
    field: cleanNullable(current.field),
    startDate: cleanNullable(current.startDate),
    endDate: cleanNullable(current.endDate),
    gpa: cleanNullable(current.gpa),
    honors: cleanNullable(current.honors),
  });

  return buildSectionReview(currentEducation, extractedEducation, {
    keyForCurrent: (item) => keyFor(item.institution, item.degree),
    prepare: (extracted, currentByKey) => {
      const institution = cleanText(extracted.institution);
      const degree = cleanText(extracted.degree);
      if (!institution || !degree) return null;

      const key = keyFor(institution, degree);
      const current = currentByKey.get(key);
      const fallback = current ? normalizeCurrent(current) : null;
      return {
        key,
        current,
        proposed: {
          institution,
          degree,
          field: cleanNullable(extracted.field) ?? fallback?.field ?? null,
          startDate: cleanNullable(extracted.startDate) ?? fallback?.startDate ?? null,
          endDate: cleanNullable(extracted.endDate) ?? fallback?.endDate ?? null,
          gpa: cleanNullable(extracted.gpa) ?? fallback?.gpa ?? null,
          honors: cleanNullable(extracted.honors) ?? fallback?.honors ?? null,
        },
      };
    },
    parse: (proposed) => resumeEducationApplyItemSchema.safeParse(proposed),
    diff: (current, parsed) => changedFieldLabels(normalizeCurrent(current), parsed, EDUCATION_FIELDS),
  });
}

export function buildResumeReview(
  profile: NonNullable<ProfileResponse>,
  resume: ResumeData
): ResumeReview {
  return {
    profile: buildResumeProfileReview(profile, resume),
    skills: buildSkillsResumeReview(profile.skills, resume.skills),
    experience: buildExperienceResumeReview(profile.experience, resume.experience),
    education: buildEducationResumeReview(profile.education, resume.education ?? []),
  };
}
