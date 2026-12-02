import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Briefcase } from "lucide-react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import DashboardPage from "@/app/(dashboard)/page";
import JobDetailPage from "@/app/(dashboard)/jobs/[id]/page";
import { AIWorkspacePage } from "@/components/ai-workspace/ai-workspace-page";
import { JobList } from "@/components/jobs/job-list";
import { queryKeys } from "@/lib/query-keys";
import { APIClientError } from "@/lib/api/errors";

const mocks = vi.hoisted(() => ({
  getCompanies: vi.fn(),
  getJob: vi.fn(),
  getJobs: vi.fn(),
  getJobStatusCounts: vi.fn(),
  getProfile: vi.fn(),
  getStats: vi.fn(),
  getDashboard: vi.fn(),
  replace: vi.fn(),
  routeId: "42",
  search: "",
}));

vi.mock("next/navigation", () => ({
  useParams: () => ({ id: mocks.routeId }),
  useRouter: () => ({ push: vi.fn(), replace: mocks.replace }),
  useSearchParams: () => new URLSearchParams(mocks.search),
}));

vi.mock("@/lib/api/clients/companies", () => ({
  getCompanies: mocks.getCompanies,
}));
vi.mock("@/lib/api/clients/jobs", () => ({
  getJob: mocks.getJob,
  getJobs: mocks.getJobs,
  getJobStatusCounts: mocks.getJobStatusCounts,
  updateJob: vi.fn(),
}));
vi.mock("@/lib/api/clients/profile", () => ({ getProfile: mocks.getProfile }));
vi.mock("@/lib/api/clients/stats", () => ({ getStats: mocks.getStats, getDashboard: mocks.getDashboard }));
vi.mock("@/lib/hooks/use-queued-job-match", () => ({
  useQueuedJobMatch: () => ({
    mutation: { isPending: false, mutate: vi.fn() },
    isMatching: false,
  }),
}));
vi.mock("@/lib/ai/writing/workspace/use-ai-content-workspace", () => ({
  useAIContentWorkspace: () => ({
    content: null,
    currentContent: "",
    currentVariantIndex: 0,
    currentVariantPrompt: null,
    discardCurrentVariant: vi.fn(),
    hasChanges: false,
    isContentLoading: false,
    isDiscarding: false,
    isSaving: false,
    isSending: false,
    modificationPrompt: "",
    navigateVariant: vi.fn(),
    recordCurrentVariantCopied: vi.fn(),
    resetChanges: vi.fn(),
    saveEdit: vi.fn(),
    sendModification: vi.fn(),
    setEditedContent: vi.fn(),
    setModificationPrompt: vi.fn(),
  }),
}));

const listJob = {
  id: 42,
  companyId: 7,
  externalId: "job-42",
  title: "Canonical Backend Engineer",
  descriptionFormat: "markdown" as const,
  url: "https://example.test/jobs/42",
  location: "Remote",
  locationType: "remote",
  salary: null,
  department: "Engineering",
  employmentType: "full-time",
  seniorityLevel: "senior",
  status: "viewed" as const,
  postedDate: "2026-07-16T00:00:00.000Z",
  discoveredAt: "2026-07-16T00:00:00.000Z",
  listingUpdatedAt: null,
  updatedAt: "2026-07-16T00:00:00.000Z",
  archivedAt: null,
  archiveSource: null,
  viewedAt: "2026-07-16T00:00:00.000Z",
  appliedAt: null,
  matchScore: 88,
  matchReasons: ["Strong experience fit"],
  matchedSkills: ["TypeScript"],
  matchResultId: "result-42",
  matchBreakdown: null,
  matchStale: false,
  matchLegacy: false,
  matchSummary: "Strong match",
  matchReasoning: [],
  matchRunId: "run-42",
  matchPolicyVersion: "policy-1",
  scoringPolicyVersion: "policy-1",
  company: {
    id: 7,
    name: "Example Company",
    logoUrl: null,
    platform: "custom",
  },
};

const detailJob = { ...listJob, description: "Build reliable local software." };

const company = {
  id: 7,
  name: "Example Company",
  careersUrl: "https://example.test/careers",
  logoUrl: null,
  notes: null,
  platform: "custom",
  boardToken: null,
  isActive: true,
  lastScrapedAt: null,
  createdAt: "2026-07-16T00:00:00.000Z",
  updatedAt: "2026-07-16T00:00:00.000Z",
};

function renderWithClient(ui: React.ReactNode) {
  const queryClient = new QueryClient({
    defaultOptions: {
      mutations: { retry: false },
      queries: { retry: false },
    },
  });
  render(<QueryClientProvider client={queryClient}>{ui}</QueryClientProvider>);
  return queryClient;
}

describe("job data consumers", () => {
  beforeEach(() => {
    mocks.search = "";
    localStorage.clear();
    mocks.routeId = "42";
    mocks.getJob.mockClear();
    mocks.getJobs.mockReset();
    mocks.getJobStatusCounts.mockResolvedValue({ new: 1, viewed: 1, interested: 0, applied: 1, rejected: 0, archived: 0 });
    mocks.getCompanies.mockResolvedValue([company]);
    mocks.getJob.mockResolvedValue(detailJob);
    mocks.getProfile.mockResolvedValue({ id: 1, name: "Test User" });
    mocks.getDashboard.mockImplementation(async () => {
      const entries = await Promise.allSettled([
        mocks.getStats(), mocks.getJobs({ matchBands: ["high", "good"] }),
        mocks.getJobs({ sortBy: "activityAt" }), mocks.getJobs({ status: "applied" }),
      ]);
      const errors: Record<string, unknown> = {};
      const keys = ["stats", "highMatches", "recentJobs", "appliedJobs"];
      const values = Object.fromEntries(entries.map((entry, index) => {
        if (entry.status === "fulfilled") return [keys[index], entry.value];
        errors[keys[index]] = { error: entry.reason.message, code: entry.reason.code, requestId: entry.reason.requestId };
        return [keys[index], null];
      }));
      return { ...values, errors };
    });
    mocks.getStats.mockResolvedValue({
      totalJobs: 3,
      totalCompanies: 1,
      highMatchJobs: 1,
      appliedJobs: 1,
      newJobs: 1,
      viewedJobs: 1,
      savedJobs: 0,
      jobsWithScore: 1,
      lastScan: null,
      totalPeople: 0,
      starredPeople: 0,
      mappedPeople: 0,
      unmatchedCompanyCount: 0,
      unmatchedPeopleCount: 0,
      period: { days: 7, start: "2026-07-11T00:00:00.000Z", end: "2026-07-18T00:00:00.000Z" },
      activeJobs: 3,
      activeHighMatchJobs: 1,
      statusCounts: { new: 1, viewed: 1, interested: 0, applied: 1, rejected: 0, archived: 0 },
      recentActivity: { discovered: 1, viewed: 1, applied: 1 },
    });
  });

  it("renders dashboard recent, top-match, and applied job responses", async () => {
    mocks.getJobs.mockImplementation(async (params: { status?: string; matchBands?: string[] }) => {
      if (params.status === "applied") {
        return {
          jobs: [{ ...listJob, id: 44, title: "Recently Applied Engineer", status: "applied", appliedAt: "2026-07-16T01:00:00.000Z" }],
          totalCount: 1,
          hasMore: false,
        };
      }
      if (params.matchBands) {
        return { jobs: [{ ...listJob, id: 43, title: "Top Match Engineer" }], totalCount: 1, hasMore: false };
      }
      const listingUpdatedAt = new Date(Date.now() - 3_600_000).toISOString();
      return { jobs: [{ ...listJob, listingUpdatedAt }], totalCount: 1, hasMore: false };
    });

    renderWithClient(<DashboardPage />);

    expect(await screen.findByText("Canonical Backend Engineer")).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Recent Jobs" })).toBeTruthy();
    expect(screen.getByText("Updated")).toBeTruthy();
    expect(screen.getAllByRole("link", { name: "View All" }).some((link) =>
      link.getAttribute("href") === "/jobs?sortBy=activityAt&sortOrder=desc")).toBe(true);
    expect(screen.getByText("Top Match Engineer")).toBeTruthy();
    expect(screen.getByText("Recently Applied Engineer")).toBeTruthy();
  });

  it("renders dashboard job failures separately from legitimate empty panels", async () => {
    mocks.getJobs.mockImplementation(async (params: { status?: string; matchBands?: string[] }) => {
      if (!params.status && !params.matchBands) {
        throw new APIClientError(
          "Recently found jobs are unavailable",
          500,
          "internal_error",
          undefined,
          "req-dashboard-jobs"
        );
      }
      return { jobs: [], totalCount: 0, hasMore: false };
    });

    renderWithClient(<DashboardPage />);

    expect(await screen.findByText("Recently found jobs are unavailable")).toBeTruthy();
    expect(screen.getByText("Request ID: req-dashboard-jobs")).toBeTruthy();
    expect(screen.queryByText("No recent jobs")).toBeNull();
    expect(screen.getByText("No high-match jobs found yet")).toBeTruthy();
  });

  it("renders the jobs list from the canonical paginated response", async () => {
    mocks.getJobs.mockImplementation(async (params: { status?: string }) => {
      if (params.status === "applied" || params.status === "interested" || params.status === "archived") {
        return { jobs: [], totalCount: 0, hasMore: false };
      }
      return { jobs: [listJob], totalCount: 1, hasMore: false };
    });

    renderWithClient(<JobList />);

    expect(await screen.findByText("Canonical Backend Engineer")).toBeTruthy();
    expect(screen.getByText("1-1 of 1")).toBeTruthy();
    expect(mocks.getJobs).toHaveBeenCalledWith(expect.objectContaining({
      sortBy: "activityAt",
      sortOrder: "desc",
    }), expect.any(AbortSignal));
  });

  it("opens an alert's exact jobs without a score or archived-status filter", async () => {
    const notificationId = "00000000-0000-4000-8000-000000000001";
    mocks.search = `notificationId=${notificationId}&sortBy=matchScore&sortOrder=desc`;
    mocks.getJobs.mockResolvedValue({ jobs: [listJob], totalCount: 1, hasMore: false });
    renderWithClient(<JobList />);
    expect(await screen.findByText(/Showing jobs included in this alert/)).toBeTruthy();
    await waitFor(() => expect(mocks.getJobs).toHaveBeenCalledWith(expect.objectContaining({
      notificationId, excludeStatus: undefined, minScore: undefined,
    }), expect.any(AbortSignal)));
  });

  it.each([
    { sortBy: "matchScore" },
    { version: 2, sortBy: "discoveredAt" },
  ])("migrates the previous default to Recent Activity", async (previousFilters) => {
    localStorage.setItem("switchy-job-filters", JSON.stringify({
      ...previousFilters,
      sortOrder: "desc",
    }));
    mocks.getJobs.mockResolvedValue({ jobs: [listJob], totalCount: 1, hasMore: false });

    renderWithClient(<JobList />);

    expect(await screen.findByText("Canonical Backend Engineer")).toBeTruthy();
    expect(mocks.getJobs).toHaveBeenCalledWith(expect.objectContaining({
      sortBy: "activityAt",
      sortOrder: "desc",
    }), expect.any(AbortSignal));
  });

  it("filters recent listing updates and retains Date Added as a sort option", async () => {
    const listingUpdatedAt = new Date(Date.now() - 3_600_000).toISOString();
    const expiredUpdate = new Date(Date.now() - 8 * 86_400_000).toISOString();
    mocks.getJobs.mockImplementation(async (params: { recentlyUpdated?: string }) => ({
      jobs: params.recentlyUpdated === "true"
        ? [{ ...listJob, listingUpdatedAt }]
        : [{ ...listJob, listingUpdatedAt }, { ...listJob, id: 43, title: "Earlier update", listingUpdatedAt: expiredUpdate }],
      totalCount: params.recentlyUpdated === "true" ? 1 : 2,
      hasMore: false,
    }));

    renderWithClient(<JobList />);
    const user = userEvent.setup();
    expect(await screen.findByText("Earlier update")).toBeTruthy();
    expect(screen.getAllByText("Updated")).toHaveLength(1);

    const filter = screen.getByRole("button", { name: "Updated in the last 7 days" });
    await user.click(filter);
    expect(filter.getAttribute("aria-pressed")).toBe("true");
    await waitFor(() => expect(mocks.getJobs).toHaveBeenCalledWith(
      expect.objectContaining({ recentlyUpdated: "true", sortBy: "activityAt" }), expect.any(AbortSignal)
    ));
    await waitFor(() => expect(screen.queryByText("Earlier update")).toBeNull());

    await user.selectOptions(screen.getByRole("combobox", { name: "Sort jobs by" }), "discoveredAt");
    await waitFor(() => expect(mocks.getJobs).toHaveBeenCalledWith(
      expect.objectContaining({ recentlyUpdated: "true", sortBy: "discoveredAt" }), expect.any(AbortSignal)
    ));
  });

  it("stores and renders the job-detail resource directly", async () => {
    const queryClient = renderWithClient(<JobDetailPage />);

    expect(await screen.findByText("Canonical Backend Engineer")).toBeTruthy();
    await waitFor(() => expect(queryClient.getQueryData(queryKeys.jobs.detail(42))).toEqual(detailJob));
    expect(mocks.getJob).toHaveBeenCalledWith(42);
  });

  it("stores and renders the AI workspace job resource directly", async () => {
    const queryClient = renderWithClient(
      <AIWorkspacePage
        contentType="cover_letter"
        emptyStateDescription="Unable to load job"
        icon={Briefcase}
        iconClassName="text-emerald-500"
        title="Cover Letter"
        workspaceHint="Tailor the letter"
      />
    );

    expect(await screen.findByText("Canonical Backend Engineer at Example Company")).toBeTruthy();
    await waitFor(() => expect(queryClient.getQueryData(queryKeys.jobs.detail(42))).toEqual(detailJob));
    expect(mocks.getJob).toHaveBeenCalledWith(42);
  });

  it("does not request job resources for an invalid route ID", async () => {
    mocks.routeId = "not-a-job";

    renderWithClient(<JobDetailPage />);

    expect(await screen.findByText("Job not found")).toBeTruthy();
    expect(mocks.getJob).not.toHaveBeenCalled();
  });

  it("renders invalid job payload failures instead of an empty state or spinner", async () => {
    mocks.getJobs.mockRejectedValue(
      new APIClientError(
        "The server returned an invalid response",
        200,
        "invalid_response",
        undefined,
        "req-invalid-jobs"
      )
    );

    renderWithClient(<JobList />);

    expect(await screen.findAllByText("Invalid server response")).not.toHaveLength(0);
    expect(screen.getAllByText("Request ID: req-invalid-jobs")).not.toHaveLength(0);
    expect(screen.queryByText("No jobs found")).toBeNull();
  });

  it("keeps a successful empty jobs response as the legitimate empty state", async () => {
    mocks.getJobs.mockResolvedValue({ jobs: [], totalCount: 0, hasMore: false });

    renderWithClient(<JobList />);

    expect(await screen.findByText("No jobs found")).toBeTruthy();
    expect(screen.queryByText("Request failed")).toBeNull();
  });

  it("keeps job results visible when only the supporting company filter query fails", async () => {
    mocks.getCompanies.mockRejectedValueOnce(
      new APIClientError("Company filters unavailable", 500, "internal_error", undefined, "req-job-companies")
    );
    mocks.getJobs.mockImplementation(async (params: { status?: string }) => {
      if (params.status) return { jobs: [], totalCount: 0, hasMore: false };
      return { jobs: [listJob], totalCount: 1, hasMore: false };
    });

    renderWithClient(<JobList />);

    expect(await screen.findByText("Company filters unavailable")).toBeTruthy();
    expect(screen.getByText("Canonical Backend Engineer")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
  });

  it("distinguishes a missing job from a server failure and retries the failed query", async () => {
    mocks.getJob.mockRejectedValueOnce(
      new APIClientError("Job not found", 404, "not_found", undefined, "req-missing")
    );
    const firstClient = renderWithClient(<JobDetailPage />);
    expect(await screen.findByText("Job not found")).toBeTruthy();
    firstClient.clear();

    mocks.getJob
      .mockRejectedValueOnce(new APIClientError("Unable to load job", 500, "internal_error", undefined, "req-retry"))
      .mockResolvedValueOnce(detailJob);
    renderWithClient(<JobDetailPage />);

    expect(await screen.findByText("Local server error")).toBeTruthy();
    expect(screen.getByText("Request ID: req-retry")).toBeTruthy();
    screen.getByRole("button", { name: "Retry" }).click();
    expect(await screen.findByText("Canonical Backend Engineer")).toBeTruthy();
  });
});
