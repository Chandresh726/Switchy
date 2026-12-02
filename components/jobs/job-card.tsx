"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { toast } from "sonner";
import { updateJob } from "@/lib/api/clients/jobs";
import type { JobSummary } from "@/lib/api/contracts/jobs";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { MatchBadge } from "./match-badge";
import { ApplyButton } from "./apply-button";
import { useQueuedJobMatch } from "@/lib/hooks/use-queued-job-match";
import type { JobStatus } from "@/lib/jobs/status";
import { isNewJob } from "@/lib/jobs/is-new-job";
import { formatJobLocation } from "@/lib/jobs/locations";
import { isRecentListingUpdate } from "@/lib/jobs/recency";
import { formatDateTime } from "@/lib/utils/format";
import { cacheOwnership } from "@/lib/query-keys";
import { getApiErrorMessage } from "@/lib/api/error-presentation";
import {
  Building2,
  Calendar,
  MapPin,
  Briefcase,
  Sparkles,
  CheckCircle,
  Star,
  DollarSign,
} from "lucide-react";

import { NewJobBadge } from "./new-job-badge";
import { UpdatedJobBadge } from "./updated-job-badge";

interface JobCardProps {
  job: Pick<
    JobSummary,
    | "id"
    | "title"
    | "url"
    | "location"
    | "sourceLocations"
    | "locationType"
    | "department"
    | "salary"
    | "employmentType"
    | "seniorityLevel"
    | "status"
    | "matchScore"
    | "postedDate"
    | "discoveredAt"
    | "listingUpdatedAt"
    | "viewedAt"
    | "company"
  >;
  currentTime: number;
}

const STATUS_COLORS: Record<string, string> = {
  new: "bg-blue-500/10 text-blue-400 border-blue-500/20",
  viewed: "bg-muted text-muted-foreground border-border",
  interested: "bg-purple-500/10 text-purple-400 border-purple-500/20",
  applied: "bg-emerald-500/10 text-emerald-400 border-emerald-500/20",
  rejected: "bg-red-500/10 text-red-400 border-red-500/20",
  archived: "bg-muted text-muted-foreground border-border",
};

const LOCATION_TYPE_ICONS: Record<string, string> = {
  remote: "Remote",
  hybrid: "Hybrid",
  onsite: "On-site",
};

const SENIORITY_LABELS: Record<string, string> = {
  entry: "Entry",
  mid: "Mid",
  senior: "Senior",
  lead: "Lead",
  manager: "Manager",
  director: "Director",
  executive: "Executive",
};

export function JobCard({ job, currentTime }: JobCardProps) {
  const queryClient = useQueryClient();
  const location = formatJobLocation(job.location, job.sourceLocations);
  const {
    mutation: calculateMatchMutation,
    isMatching,
  } = useQueuedJobMatch({ jobId: job.id });
  const isReadOnlyPostingAction = job.status === "applied" || job.status === "archived";
  const showUpdated = isRecentListingUpdate(job.listingUpdatedAt, currentTime);
  const showNew = !showUpdated && isNewJob({ ...job, currentTime });

  const updateStatusMutation = useMutation({
    mutationFn: async (newStatus: JobStatus) => {
      return updateJob(job.id, { status: newStatus });
    },
    onSuccess: () => void cacheOwnership.jobMutation(queryClient, {
      jobId: job.id,
      companyId: job.company.id,
    }),
    onError: (error) => toast.error(getApiErrorMessage(error, "Failed to update job status")),
  });

  const formatDate = (dateStr: string | null) => {
    if (!dateStr) return null;
    const date = new Date(dateStr);
    return date.toLocaleDateString("en-US", { month: "short", day: "numeric" });
  };

  return (
    <article className="group block rounded-lg border border-border bg-card/70 p-3 transition-all hover:border-border">
      {/* Header */}
      <div className="flex items-start justify-between gap-4">
        <div className="flex min-w-0 items-start gap-3">
          {/* Company Logo */}
          {job.company.logoUrl ? (
            /* eslint-disable-next-line @next/next/no-img-element */
            <img
              src={job.company.logoUrl}
              alt={job.company.name}
              className="h-9 w-9 shrink-0 rounded bg-muted object-contain p-1"
            />
          ) : (
            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded bg-muted text-base font-medium text-muted-foreground">
              {job.company.name.charAt(0).toUpperCase()}
            </div>
          )}

          <div className="min-w-0 flex-1">
            <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5">
              <h3 className="truncate font-medium text-foreground">
                <Link href={`/jobs/${job.id}`} className="hover:underline">
                  {job.title}
                </Link>
              </h3>
              {showUpdated && <UpdatedJobBadge />}
              {showNew && <NewJobBadge />}
            </div>
            <p className="flex items-center gap-1 text-sm text-muted-foreground">
              <Building2 className="h-3.5 w-3.5 shrink-0" />
              {job.company.name}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <MatchBadge score={job.matchScore} />
          {job.status !== "new" && (
            <Badge
              variant="outline"
              className={STATUS_COLORS[job.status] || STATUS_COLORS.new}
            >
              {job.status}
            </Badge>
          )}
        </div>
      </div>

      {/* Meta */}
      <div className="mt-2.5 flex flex-wrap items-center gap-x-3 gap-y-1.5 text-xs text-muted-foreground">
        {job.salary && (
          <span className="flex items-center gap-1 text-emerald-400">
            <DollarSign className="h-3.5 w-3.5" />
            {job.salary}
          </span>
        )}
        {job.seniorityLevel && (
          <Badge variant="outline" className="border-border text-muted-foreground">
            {SENIORITY_LABELS[job.seniorityLevel] || job.seniorityLevel}
          </Badge>
        )}
        {location && (
          <span className="flex items-center gap-1">
            <MapPin className="h-3.5 w-3.5" />
            {location}
          </span>
        )}
        {job.locationType && (
          <Badge variant="outline" className="border-border text-muted-foreground">
            {LOCATION_TYPE_ICONS[job.locationType] || job.locationType}
          </Badge>
        )}
        {job.department && (
          <span className="flex items-center gap-1">
            <Briefcase className="h-3.5 w-3.5" />
            {job.department}
          </span>
        )}
        {job.postedDate && (
          <span className="flex items-center gap-1">
            <Calendar className="h-3.5 w-3.5" />
            {formatDate(job.postedDate)}
          </span>
        )}
        {job.listingUpdatedAt && (
          <time dateTime={job.listingUpdatedAt} title={formatDateTime(new Date(job.listingUpdatedAt))}>
            Listing updated {formatDate(job.listingUpdatedAt)}
          </time>
        )}
      </div>

      {/* Actions */}
      <div className="mt-3 flex items-center justify-between border-t border-border pt-2.5">
        {/* Left side - Save and Mark Applied buttons */}
        <div className="flex items-center gap-2">
          {/* Save/Unsave Button */}
          {job.status === "interested" ? (
            <Button
              variant="ghost"
              size="xs"
              onClick={() => updateStatusMutation.mutate("viewed")}
              className="text-purple-400 hover:text-purple-300"
            >
              <Star className="h-3.5 w-3.5 fill-current" />
              Saved
            </Button>
          ) : job.status !== "applied" ? (
            <Button
              variant="ghost"
              size="xs"
              onClick={() => updateStatusMutation.mutate("interested")}
            >
              <Star className="h-3.5 w-3.5" />
              Save
            </Button>
          ) : null}

          {/* Mark Applied / Applied Button */}
          {job.status === "applied" ? (
            <Button
              variant="ghost"
              size="xs"
              onClick={() => updateStatusMutation.mutate("viewed")}
              className="text-emerald-400 hover:text-emerald-300"
            >
              <CheckCircle className="h-3.5 w-3.5 fill-current" />
              Applied
            </Button>
          ) : (
            <Button
              variant="ghost"
              size="xs"
              onClick={() => updateStatusMutation.mutate("applied")}
            >
              <CheckCircle className="h-3.5 w-3.5" />
              Mark Applied
            </Button>
          )}

          {/* Calculate Match - only show if no score */}
          {job.matchScore === null && (
            <Button
              variant="ghost"
              size="xs"
              onClick={() => calculateMatchMutation.mutate()}
              disabled={isMatching}
            >
              <Sparkles className="h-3.5 w-3.5" />
              {isMatching ? "Scoring..." : "Score"}
            </Button>
          )}
        </div>

        {/* Right side - Apply button */}
        <div>
          <ApplyButton
            url={job.url}
            size="xs"
            label={isReadOnlyPostingAction ? "Check Posting" : "Apply"}
            confirmOnOpen={!isReadOnlyPostingAction}
            onApply={
              isReadOnlyPostingAction
                ? undefined
                : () => {
                    if (job.status !== "applied") {
                      updateStatusMutation.mutate("applied");
                    }
                  }
            }
          />
        </div>
      </div>
    </article>
  );
}
