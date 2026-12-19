import type { ReactNode } from "react";

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";

import CompanyLayout from "@/app/(dashboard)/companies/[id]/layout";
import JobsPage from "@/app/(dashboard)/companies/[id]/jobs/page";
import NotesPage from "@/app/(dashboard)/companies/[id]/notes/page";
import PeoplePage from "@/app/(dashboard)/companies/[id]/people/page";
import ActivityPage from "@/app/(dashboard)/companies/[id]/activity/page";
import { companyOverviewResponseSchema } from "@/lib/api/contracts/companies";
import { queryKeys } from "@/lib/query-keys";

const mocks = vi.hoisted(() => ({
  getCompanyOverview: vi.fn(),
  paramsId: "7",
  pathname: "/companies/7/jobs",
}));
vi.mock("next/navigation", () => ({
  useParams: () => ({ id: mocks.paramsId }),
  usePathname: () => mocks.pathname,
}));
vi.mock("@/lib/hooks/use-match-session", () => ({ useMatchSession: vi.fn() }));
vi.mock("@/lib/api/clients/companies", () => ({
  getCompanyOverview: mocks.getCompanyOverview,
  matchCompanies: vi.fn(),
  refreshCompanyJobs: vi.fn(),
}));
vi.mock("@/components/companies/company-detail/company-layout-client", () => ({
  CompanyLayoutClient: ({ children }: { children: ReactNode }) => children,
}));
vi.mock("@/components/companies/company-detail", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/components/companies/company-detail")
  >()),
  CompanyHeader: () => null,
  CompanyStats: () => null,
  CompanyActions: () => null,
  CompanyJobsTab: ({ company }: { company: { name: string } }) => (
    <p>{company.name}</p>
  ),
  CompanyNotesTab: ({
    companyId,
    note,
  }: {
    companyId: number;
    note: string;
  }) => (
    <p>
      {companyId}: {note}
    </p>
  ),
  CompanyPeopleTab: ({ people }: { people: unknown[] }) => (
    <p>{people.length} people</p>
  ),
  CompanyActivityTab: ({
    activity,
  }: {
    activity: { scrapeLogs: unknown[] };
  }) => <p>{activity.scrapeLogs.length} scrapes</p>,
}));

function makeOverview(companyOverrides: Record<string, unknown> = {}, openJobs = 0) {
  return companyOverviewResponseSchema.parse({
    company: {
      id: 7,
      name: "Example",
      careersUrl: "https://example.test",
      logoUrl: null,
      notes: "Original note",
      platform: "custom",
      canScrapeJobs: false,
      isActive: true,
      lastScrapedAt: null,
      ...companyOverrides,
    },
    stats: {
      openJobs,
      highMatchJobs: 0,
      mappedPeople: 0,
      starredPeople: 0,
      statusCounts: { new: openJobs, viewed: 0, interested: 0, applied: 0, rejected: 0, archived: 0 },
      jobsDiscoveredLast7Days: openJobs,
      lastJobDiscoveredAt: null,
    },
    jobs: [],
    topMatches: [],
    people: [],
    activity: { scrapeLogs: [], matchSessions: [] },
  });
}

function renderInLayout(client: QueryClient, children: ReactNode) {
  return (
    <QueryClientProvider client={client}>
      <CompanyLayout>{children}</CompanyLayout>
    </QueryClientProvider>
  );
}

it("shares the layout overview with every tab and propagates cache updates", async () => {
  const overview = makeOverview();
  mocks.getCompanyOverview.mockResolvedValue(overview);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    renderInLayout(
      client,
      <>
        <JobsPage />
        <NotesPage />
        <PeoplePage />
        <ActivityPage />
      </>
    )
  );
  expect(await screen.findByText("Example")).toBeTruthy();
  expect(screen.getByText("7: Original note")).toBeTruthy();
  expect(screen.getByText("0 people")).toBeTruthy();
  expect(screen.getByText("0 scrapes")).toBeTruthy();
  expect(mocks.getCompanyOverview).toHaveBeenCalledExactlyOnceWith(7, "jobs");
  await act(async () => {
    client.setQueryData(queryKeys.companies.overview(7, "jobs"), {
      ...overview,
      company: { ...overview.company, name: "Updated", notes: "Saved note" },
    });
  });
  expect(await screen.findByText("Updated")).toBeTruthy();
  expect(screen.getByText("7: Saved note")).toBeTruthy();
  expect(mocks.getCompanyOverview).toHaveBeenCalledTimes(1);
});

it("reuses fresh same-company overview on notes, reloads on invalidation, and never shows wrong-company data", async () => {
  mocks.getCompanyOverview.mockReset();
  mocks.paramsId = "7";
  mocks.pathname = "/companies/7/jobs";
  const overview7 = makeOverview({ name: "Alpha Co", careersUrl: "https://alpha.test", notes: "Alpha note" }, 1);
  mocks.getCompanyOverview
    .mockResolvedValueOnce(overview7)
    .mockResolvedValueOnce({ ...overview7, company: { ...overview7.company, notes: "Refreshed note" } });
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: 60 * 1000 } },
  });
  const { rerender } = render(renderInLayout(client, <JobsPage />));
  expect(await screen.findByText("Alpha Co")).toBeTruthy();
  expect(mocks.getCompanyOverview).toHaveBeenCalledExactlyOnceWith(7, "jobs");

  mocks.pathname = "/companies/7/notes";
  rerender(renderInLayout(client, <NotesPage />));
  expect(await screen.findByText("7: Alpha note")).toBeTruthy();
  expect(mocks.getCompanyOverview).toHaveBeenCalledTimes(1);

  await act(async () => {
    await client.invalidateQueries({ queryKey: queryKeys.companies.overview(7) });
  });
  expect(await screen.findByText("7: Refreshed note")).toBeTruthy();
  expect(mocks.getCompanyOverview).toHaveBeenLastCalledWith(7, "notes");

  mocks.paramsId = "8";
  mocks.pathname = "/companies/8/jobs";
  mocks.getCompanyOverview.mockImplementationOnce(() => new Promise(() => {}));
  rerender(renderInLayout(client, <JobsPage />));
  expect(screen.queryByText("Alpha Co")).toBeNull();
  expect(mocks.getCompanyOverview).toHaveBeenLastCalledWith(8, "jobs");
});

it.each([
  { label: "invalidated sibling overview under a 60s staleTime", staleTime: 60 * 1000, invalidate: true, freshNote: "Fresh note" },
  { label: "non-invalidated but stale sibling overview (staleTime: 0)", staleTime: 0, invalidate: false, freshNote: "Refetched note" },
])("does not mount the notes editor from an $label while notes fetches", async ({ staleTime, invalidate, freshNote }) => {
  mocks.getCompanyOverview.mockReset();
  mocks.paramsId = "7";
  mocks.pathname = "/companies/7/jobs";
  const overview7 = makeOverview({ name: "Alpha Co", careersUrl: "https://alpha.test", notes: "Stale note" }, 1);

  let resolveNotes: ((value: typeof overview7) => void) | undefined;
  mocks.getCompanyOverview
    .mockResolvedValueOnce(overview7)
    .mockImplementationOnce(() => new Promise((resolve) => { resolveNotes = resolve; }));
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime } },
  });
  const view = render(renderInLayout(client, <JobsPage />));
  expect(await screen.findByText("Alpha Co")).toBeTruthy();

  if (invalidate) {
    await act(async () => {
      await client.invalidateQueries({ queryKey: queryKeys.companies.overview(7), refetchType: "none" });
    });
  }

  mocks.pathname = "/companies/7/notes";
  view.rerender(renderInLayout(client, <NotesPage />));
  expect(screen.queryByText("7: Stale note")).toBeNull();
  expect(mocks.getCompanyOverview).toHaveBeenLastCalledWith(7, "notes");

  await act(async () => {
    resolveNotes?.({ ...overview7, company: { ...overview7.company, notes: freshNote } });
  });
  expect(await screen.findByText(`7: ${freshNote}`)).toBeTruthy();
});
