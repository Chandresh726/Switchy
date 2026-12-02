"use client";

import { useQuery } from "@tanstack/react-query";
import {
  Briefcase,
  Building2,
  Star,
  TrendingUp,
  Clock,
  RefreshCw,
  AlertCircle,
  Eye,
  Zap,
  ArrowRight,
  Send,
  Sparkles,
  Users,
} from "lucide-react";
import Link from "next/link";
import { NewJobBadge } from "@/components/jobs/new-job-badge";
import { UpdatedJobBadge } from "@/components/jobs/updated-job-badge";
import { MatchBadge } from "@/components/jobs/match-badge";
import { Button } from "@/components/ui/button";
import { ApiErrorState } from "@/components/ui/api-error-state";
import { Skeleton } from "@/components/ui/skeleton";
import { isNewJob } from "@/lib/jobs/is-new-job";
import { formatJobLocation } from "@/lib/jobs/locations";
import { isRecentListingUpdate } from "@/lib/jobs/recency";
import { useCurrentTime } from "@/lib/hooks/use-current-time";
import { formatDateTime, formatRelativeTime } from "@/lib/utils/format";
import { getSessionStatusConfig } from "@/lib/utils/status-config";
import { getProfile } from "@/lib/api/clients/profile";
import { APIClientError } from "@/lib/api/errors";
import { getDashboard } from "@/lib/api/clients/stats";
import type { JobSummary } from "@/lib/api/contracts/jobs";
import { queryKeys } from "@/lib/query-keys";


function StatCard({
  title,
  value,
  icon: Icon,
  color,
  subtitle,
  href,
}: {
  title: string;
  value: number;
  icon: React.ElementType;
  color: string;
  subtitle?: string;
  href?: string;
}) {
  const content = (
    <div className="flex h-full items-center justify-between">
      <div className="flex min-w-0 flex-col justify-center px-4 py-3.5">
        <p className="text-sm font-medium text-muted-foreground">{title}</p>
        <div className="mt-1 flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
          <span className="text-2xl font-semibold text-foreground tracking-tight tabular-nums">{value}</span>
          {subtitle && <span className="whitespace-nowrap text-xs text-muted-foreground font-medium">{subtitle}</span>}
        </div>
      </div>
      <div className="pr-4 shrink-0">
        <div
          className={`flex h-10 w-10 items-center justify-center rounded-lg ${color
            .replace("text-", "bg-")
            .replace("500", "500/10")} ${color}`}
        >
          <Icon className="h-5 w-5" />
        </div>
      </div>
    </div>
  );

  const containerClasses = "relative block h-full overflow-hidden rounded-xl border border-border bg-card transition-all hover:border-border hover:bg-card";

  if (href) {
    return (
      <Link href={href} className={`group ${containerClasses}`}>
        {content}
      </Link>
    );
  }

  return (
    <div className={containerClasses}>
      {content}
    </div>
  );
}

/* eslint-disable @next/next/no-img-element */
function JobRow({
  job,
  currentTime,
  showActivity = false,
}: {
  job: JobSummary;
  currentTime: number;
  showActivity?: boolean;
}) {
  const location = formatJobLocation(job.location, job.sourceLocations);
  const listingUpdatedAt = showActivity ? job.listingUpdatedAt : null;
  const shouldShowUpdatedTag = isRecentListingUpdate(listingUpdatedAt, currentTime);
  const shouldShowNewTag = !shouldShowUpdatedTag && isNewJob({
    discoveredAt: job.discoveredAt,
    viewedAt: job.viewedAt,
    status: job.status,
    currentTime,
  });
  const displayedDate = listingUpdatedAt ?? job.discoveredAt;
  const datePrefix = listingUpdatedAt && !shouldShowUpdatedTag ? "Updated " : "";
  return (
    <Link
      href={`/jobs/${job.id}`}
      className="group flex items-center justify-between gap-3 rounded-lg border border-border bg-card p-2.5 transition-all hover:border-border hover:bg-card"
    >
      <div className="flex items-center gap-3 min-w-0 flex-1">
        {job.company.logoUrl ? (
          <img
            src={job.company.logoUrl}
            alt={job.company.name}
            className="h-8 w-8 rounded-md bg-muted object-contain p-1"
          />
        ) : (
          <div className="flex h-8 w-8 items-center justify-center rounded-md bg-muted text-xs font-medium text-muted-foreground">
            {job.company.name.charAt(0).toUpperCase()}
          </div>
        )}
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <h3 className="truncate text-sm font-medium text-foreground group-hover:text-emerald-400 transition-colors">
              {job.title}
            </h3>
            {shouldShowNewTag && <NewJobBadge />}
            {shouldShowUpdatedTag && <UpdatedJobBadge />}
          </div>
          <div className="flex min-w-0 items-center gap-2 text-xs text-muted-foreground mt-0.5">
            <span>{job.company.name}</span>
            {location && (
              <>
                <span>&bull;</span>
                <span className="truncate" title={location}>{location}</span>
              </>
            )}
          </div>
        </div>
      </div>

      <div className="flex flex-col items-end gap-1.5 shrink-0">
        {job.matchScore !== null && (
          <MatchBadge score={job.matchScore} size="sm" />
        )}
        <span className="text-[10px] text-muted-foreground font-medium">
          {displayedDate ? (
            <time dateTime={displayedDate} title={formatDateTime(new Date(displayedDate))}>
              {datePrefix}{formatRelativeTime(new Date(displayedDate))}
            </time>
          ) : "Date unavailable"}
        </span>
      </div>
    </Link>
  );
}


export default function DashboardPage() {
  const profileQuery = useQuery({
    queryKey: queryKeys.profile.detail(),
    queryFn: async () => {
      return getProfile();
    },
  });

  const dashboardQuery = useQuery({
    queryKey: [...queryKeys.stats.all, "dashboard"],
    queryFn: ({ signal }) => getDashboard(signal),
    refetchOnMount: "always",
    refetchOnWindowFocus: "always",
  });
  const currentTime = useCurrentTime(dashboardQuery.dataUpdatedAt);
  const section = <T,>(key: string, data: T | null | undefined) => {
    const error = dashboardQuery.data?.errors[key];
    return { data, isLoading: dashboardQuery.isLoading, isError: dashboardQuery.isError || Boolean(error),
      error: error ? new APIClientError(error.error, 500, error.code, undefined, error.requestId) : dashboardQuery.error,
      refetch: dashboardQuery.refetch };
  };
  const statsQuery = section("stats", dashboardQuery.data?.stats);
  const highMatchQuery = section("highMatches", dashboardQuery.data?.highMatches);
  const recentJobsQuery = section("recentJobs", dashboardQuery.data?.recentJobs);
  const appliedJobsQuery = section("appliedJobs", dashboardQuery.data?.appliedJobs);
  const profile = profileQuery.data;
  const stats = statsQuery.data;
  const isInitialLoading = profileQuery.isLoading || statsQuery.isLoading;
  const highMatchData = highMatchQuery.data;
  const recentJobsData = recentJobsQuery.data;
  const appliedJobsData = appliedJobsQuery.data;
  const userName = profile?.name?.split(" ")[0] || "there";
  const highMatchJobs: JobSummary[] = highMatchData?.jobs || [];
  const recentJobs: JobSummary[] = recentJobsData?.jobs || [];
  const appliedJobs: JobSummary[] = appliedJobsData?.jobs || [];
  const lastScan = stats?.lastScan;
  const lastScanStatusConfig = lastScan
    ? getSessionStatusConfig(lastScan.status)
    : null;
  const lastScanDisplayTime = lastScan
    ? new Date(lastScan.scheduledForAt ?? lastScan.startedAt)
    : null;

  return (
    <div className="space-y-5">
      {/* Header */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-2xl font-semibold text-foreground tracking-tight">
            Dashboard
          </h1>
          <p className="mt-1 text-muted-foreground">
            Welcome back, {userName}. Here&apos;s what&apos;s happening with your job search.
          </p>
        </div>

        {/* Recent Activity / Last Scan */}
        {lastScan && (
          <Link
            href={`/history/scrape/${lastScan.id}`}
            className="group flex w-full shrink-0 items-center justify-between gap-4 rounded-xl border border-border bg-card p-4 transition-all hover:border-border/80 hover:bg-muted/30 lg:w-[calc((100%-2rem)/3)]"
          >
            <div className="flex items-center gap-4">
              <div
                className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-lg ${lastScanStatusConfig?.bgColor ?? "bg-muted"}`}
              >
                {lastScan.status === "in_progress" ? (
                  <RefreshCw className="h-5 w-5 animate-spin text-blue-500" />
                ) : lastScanStatusConfig ? (
                  <lastScanStatusConfig.icon className={`h-5 w-5 ${lastScanStatusConfig.color}`} />
                ) : (
                  <AlertCircle className="h-5 w-5 text-red-500" />
                )}
              </div>
              <div>
                <div className="flex items-center gap-2">
                  <span className="text-xs font-medium uppercase tracking-wider text-muted-foreground">Latest Scan</span>
                  <span className="text-xs text-muted-foreground">&bull;</span>
                  <span className="text-xs text-muted-foreground">
                    {lastScanDisplayTime ? formatRelativeTime(lastScanDisplayTime) : "-"}
                  </span>
                </div>
                <div className="flex items-center gap-2 mt-0.5">
                  <span className="font-medium text-foreground group-hover:text-foreground/80 transition-colors">
                    {lastScan.status === "in_progress"
                      ? "Scanning..."
                      : (lastScanStatusConfig?.label ?? "Failed")}
                  </span>
                  <span className="text-xs text-muted-foreground">{lastScan.companiesCompleted}/{lastScan.companiesTotal} companies</span>
                </div>
              </div>
            </div>

            <div className="flex items-center gap-4">
              <div className="text-right">
                <p className="text-lg font-semibold text-emerald-400">+{lastScan.totalJobsAdded}</p>
                <p className="text-[10px] text-muted-foreground uppercase tracking-wider">New Jobs</p>
              </div>
              <ArrowRight className="h-4 w-4 text-muted-foreground group-hover:text-foreground transition-colors shrink-0" />
            </div>
          </Link>
        )}
      </div>

      {profileQuery.isError || statsQuery.isError ? (
        <ApiErrorState
          error={profileQuery.error ?? statsQuery.error}
          fallbackMessage="Dashboard summary data could not be loaded."
          onRetry={() => {
            void profileQuery.refetch();
            void statsQuery.refetch();
          }}
        />
      ) : null}

      {/* Stats Grid */}
      {!statsQuery.isError ? <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
        {isInitialLoading ? (
          <>
            {[...Array(5)].map((_, i) => (
              <div key={i} className="rounded-xl border border-border bg-card p-4">
                <div className="flex items-center justify-between">
                  <div className="space-y-3">
                    <Skeleton className="h-4 w-20" />
                    <Skeleton className="h-7 w-12" />
                  </div>
                  <Skeleton className="h-10 w-10 rounded-lg" />
                </div>
              </div>
            ))}
          </>
        ) : (
          <>
            <StatCard
              title="New Jobs"
              value={stats?.newJobs ?? 0}
              icon={Briefcase}
              color="text-blue-500"
              subtitle="this week"
            />
            <StatCard
              title="Good+ Matches"
              value={stats?.highMatchJobs ?? 0}
              icon={Star}
              color="text-amber-500"
              subtitle="good match or better"
            />
            <StatCard
              title="Applied"
              value={stats?.appliedJobs ?? 0}
              icon={Send}
              color="text-emerald-500"
            />
            <StatCard
              title="Companies"
              value={stats?.totalCompanies ?? 0}
              icon={Building2}
              color="text-purple-500"
            />
            <StatCard
              title="People"
              value={stats?.totalPeople ?? 0}
              icon={Users}
              color="text-cyan-500"
              href="/people"
            />
          </>
        )}
      </div> : null}

      <div className="grid gap-4 lg:grid-cols-3">
        {/* Main Content Column (2/3 width) */}
        <div className="lg:col-span-2 space-y-4">
          {/* Getting Started (Conditional) */}
          {!isInitialLoading && !profileQuery.isError && !statsQuery.isError && (!profile?.name || (stats?.totalCompanies ?? 0) === 0) && (
            <div className="mb-4 rounded-xl border border-border bg-gradient-to-br from-card to-muted/40 p-4">
              <div className="flex items-start justify-between">
                <div>
                  <h2 className="text-base font-medium text-foreground mb-1">Getting Started</h2>
                  <p className="text-sm text-muted-foreground mb-3">Complete these steps to start finding your dream job.</p>
                </div>
              </div>

              <div className="grid gap-3 sm:grid-cols-3">
                <Link
                  href="/profile"
                  className="flex items-center gap-3 rounded-lg border border-border bg-card p-3 transition-colors hover:bg-muted hover:border-border"
                >
                  <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-muted text-foreground/80 font-medium text-sm border border-border">1</div>
                  <div>
                    <p className="text-sm font-medium text-foreground">Upload Resume</p>
                    <p className="text-xs text-muted-foreground">To match skills</p>
                  </div>
                </Link>

                <Link
                  href="/companies"
                  className="flex items-center gap-3 rounded-lg border border-border bg-card p-3 transition-colors hover:bg-muted hover:border-border"
                >
                  <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-muted text-foreground/80 font-medium text-sm border border-border">2</div>
                  <div>
                    <p className="text-sm font-medium text-foreground">Add Companies</p>
                    <p className="text-xs text-muted-foreground">To track jobs</p>
                  </div>
                </Link>

                <Link
                  href="/jobs"
                  className="flex items-center gap-3 rounded-lg border border-border bg-card p-3 transition-colors hover:bg-muted hover:border-border"
                >
                  <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-muted text-foreground/80 font-medium text-sm border border-border">3</div>
                  <div>
                    <p className="text-sm font-medium text-foreground">Review Matches</p>
                    <p className="text-xs text-muted-foreground">And apply</p>
                  </div>
                </Link>
              </div>
            </div>
          )}

          {/* Recent Jobs */}
          <div className="rounded-xl border border-border bg-card p-4">
            <div className="flex items-center justify-between mb-3">
              <div className="flex items-center gap-2">
                <div className="p-1.5 rounded-md bg-blue-500/10">
                  <Clock className="h-4 w-4 text-blue-500" />
                </div>
                <div>
                  <h2 className="text-base font-medium text-foreground">Recent Jobs</h2>
                  <p className="text-xs text-muted-foreground">New and updated listings</p>
                </div>
              </div>
              <Link href="/jobs?sortBy=activityAt&sortOrder=desc">
                <Button variant="ghost" size="sm" className="text-muted-foreground hover:text-foreground h-8">
                  View All
                </Button>
              </Link>
            </div>

            <div className="max-h-[21.5rem] space-y-1.5 overflow-y-auto pr-1 [&>a]:h-16">
              {recentJobsQuery.isError ? (
                <ApiErrorState
                  error={recentJobsQuery.error}
                  fallbackMessage="Recent jobs could not be loaded."
                  onRetry={() => void recentJobsQuery.refetch()}
                />
              ) : recentJobs.length > 0 ? (
                recentJobs.map((job) => (
                  <JobRow key={job.id} job={job} currentTime={currentTime} showActivity />
                ))
              ) : (
                <div className="flex flex-col items-center justify-center py-8 text-center border border-dashed border-border rounded-lg">
                  <Briefcase className="h-8 w-8 text-muted-foreground mb-2" />
                  <p className="text-sm text-muted-foreground">No recent jobs</p>
                </div>
              )}
            </div>
          </div>

          {/* High Match Jobs */}
          <div className="rounded-xl border border-border bg-card p-4">
            <div className="flex items-center justify-between mb-3">
              <div className="flex items-center gap-2">
                <div className="p-1.5 rounded-md bg-amber-500/10">
                  <Zap className="h-4 w-4 text-amber-500" />
                </div>
                <div>
                  <h2 className="text-base font-medium text-foreground">Top Matches</h2>
                  <p className="text-xs text-muted-foreground">Good or high compatibility</p>
                </div>
              </div>
              <Link href="/jobs?matchBands=high,good&sortBy=matchScore&sortOrder=desc">
                <Button variant="ghost" size="sm" className="text-muted-foreground hover:text-foreground h-8">
                  View All
                </Button>
              </Link>
            </div>

            <div className="max-h-[17rem] space-y-1.5 overflow-y-auto pr-1">
              {highMatchQuery.isError ? (
                <ApiErrorState
                  error={highMatchQuery.error}
                  fallbackMessage="Top matches could not be loaded."
                  onRetry={() => void highMatchQuery.refetch()}
                />
              ) : highMatchJobs.length > 0 ? (
                highMatchJobs.map((job) => (
                  <JobRow key={job.id} job={job} currentTime={currentTime} />
                ))
              ) : (
                <div className="flex flex-col items-center justify-center py-8 text-center border border-dashed border-border rounded-lg">
                  <Star className="h-8 w-8 text-muted-foreground mb-2" />
                  <p className="text-sm text-muted-foreground">No high-match jobs found yet</p>
                  <p className="text-xs text-muted-foreground">Try adding more companies or skills</p>
                </div>
              )}
            </div>
          </div>
        </div>

        {/* Sidebar Column (1/3 width) */}
        <div className="space-y-4">
          {/* Recently Applied */}
          <div className="rounded-xl border border-border bg-card p-4">
            <div className="flex items-center justify-between mb-3">
              <div className="flex items-center gap-2">
                <Send className="h-4 w-4 text-emerald-500" />
                <h2 className="text-base font-medium text-foreground">Recent Applications</h2>
              </div>
              <Link href="/jobs?tab=applied">
                <Button variant="ghost" size="sm" className="text-muted-foreground hover:text-foreground h-8 w-8 p-0">
                  <ArrowRight className="h-4 w-4" />
                </Button>
              </Link>
            </div>

            <div className="space-y-3">
              {appliedJobsQuery.isError ? (
                <ApiErrorState
                  error={appliedJobsQuery.error}
                  fallbackMessage="Recent applications could not be loaded."
                  onRetry={() => void appliedJobsQuery.refetch()}
                />
              ) : appliedJobs.length > 0 ? (
                appliedJobs.slice(0, 5).map((job) => (
                  <Link
                    key={job.id}
                    href={`/jobs/${job.id}`}
                    className="block group"
                  >
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0">
                        <p className="text-sm font-medium text-foreground/80 group-hover:text-emerald-400 truncate transition-colors">
                          {job.title}
                        </p>
                        <p className="text-xs text-muted-foreground mt-0.5">{job.company.name}</p>
                      </div>
                      <span className="text-[10px] text-muted-foreground shrink-0 mt-1">
                        {job.appliedAt ? formatRelativeTime(new Date(job.appliedAt)) : ''}
                      </span>
                    </div>
                  </Link>
                ))
              ) : (
                <div className="text-center py-6">
                  <p className="text-sm text-muted-foreground">No applications yet</p>
                </div>
              )}
            </div>
          </div>

          {/* Quick Insights */}
          <div className="rounded-xl border border-border bg-card p-4">
            <div className="flex items-center gap-2 mb-3">
              <TrendingUp className="h-4 w-4 text-purple-500" />
              <h2 className="text-base font-medium text-foreground">Insights</h2>
            </div>

            <div className="space-y-2">
                <div className="flex items-center justify-between p-2.5 rounded-lg bg-muted/50 border border-border/50">
                <span className="text-sm text-muted-foreground">Saved Jobs</span>
                <div className="flex items-center gap-2">
                  <span className="text-sm font-medium text-foreground">{stats?.savedJobs || "-"}</span>
                  <Star className="h-3.5 w-3.5 text-purple-500" />
                </div>
              </div>

                <div className="flex items-center justify-between p-2.5 rounded-lg bg-muted/50 border border-border/50">
                <span className="text-sm text-muted-foreground">Viewed Jobs</span>
                <div className="flex items-center gap-2">
                  <span className="text-sm font-medium text-foreground">{stats?.viewedJobs || "-"}</span>
                  <Eye className="h-3.5 w-3.5 text-muted-foreground" />
                </div>
              </div>

                <div className="flex items-center justify-between p-2.5 rounded-lg bg-muted/50 border border-border/50">
                <span className="text-sm text-muted-foreground">Scored Jobs</span>
                <div className="flex items-center gap-2">
                  <span className="text-sm font-medium text-foreground">{stats?.jobsWithScore || "-"}</span>
                  <Sparkles className="h-3.5 w-3.5 text-muted-foreground" />
                </div>
              </div>

              {stats?.totalJobs && stats.totalJobs > 0 && stats.highMatchJobs > 0 ? (
                <div className="mt-3 p-2.5 rounded-lg bg-gradient-to-br from-amber-500/10 to-transparent border border-amber-500/20">
                  <p className="text-xs text-foreground/80 leading-relaxed text-center">
                    <span className="font-semibold text-amber-400 text-sm">
                      {Math.round((stats.highMatchJobs / stats.totalJobs) * 100)}%
                    </span>{" "}
                    of tracked jobs are a high match.
                  </p>
                </div>
              ) : null}

              {/* People divider */}
              {stats && (
                <>
                  <div className="flex items-center gap-2 pt-1">
                    <div className="h-px flex-1 bg-border" />
                    <span className="text-[10px] font-medium uppercase tracking-wider text-muted-foreground">People</span>
                    <div className="h-px flex-1 bg-border" />
                  </div>

                  <div className="flex items-center justify-between p-2.5 rounded-lg bg-muted/50 border border-border/50">
                    <span className="text-sm text-muted-foreground">Total Active</span>
                    <div className="flex items-center gap-2">
                      <span className="text-sm font-medium text-foreground">{stats.totalPeople || "-"}</span>
                      <Users className="h-3.5 w-3.5 text-cyan-500" />
                    </div>
                  </div>

                  <div className="flex items-center justify-between p-2.5 rounded-lg bg-muted/50 border border-border/50">
                    <span className="text-sm text-muted-foreground">Starred</span>
                    <div className="flex items-center gap-2">
                      <span className="text-sm font-medium text-foreground">{stats.starredPeople || "-"}</span>
                      <Star className="h-3.5 w-3.5 text-amber-400" />
                    </div>
                  </div>
                </>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
