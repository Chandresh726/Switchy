import { apiRoute, type IdRouteContext } from "@/lib/api";
import { jobIdParamsSchema, jobResourceUpdateBodySchema } from "@/lib/api/contracts/jobs";
import { deleteJob, getJob, updateJob } from "@/lib/application/jobs-service";

export const GET = apiRoute(async (_request, { params }: IdRouteContext) =>
  getJob(jobIdParamsSchema.parse(await params).id),
{ fallbackMessage: "Failed to fetch job", fallbackCode: "job_fetch_failed" });

export const PATCH = apiRoute(async (request, { params }: IdRouteContext) =>
  updateJob(jobIdParamsSchema.parse(await params).id, jobResourceUpdateBodySchema.parse(await request.json())),
{ mutate: true, fallbackMessage: "Failed to update job", fallbackCode: "job_update_failed" });

export const DELETE = apiRoute(async (_request, { params }: IdRouteContext) =>
  deleteJob(jobIdParamsSchema.parse(await params).id),
{ mutate: true, fallbackMessage: "Failed to delete job", fallbackCode: "job_delete_failed" });
