import { eq } from "drizzle-orm";

import { db } from "@/lib/db";
import { jobs, companies } from "@/lib/db/schema";

export interface JobDataWithCompany {
  id: number;
  title: string;
  description: string | null;
  companyName: string;
  status: string;
  location: string | null;
  employmentType: string | null;
  url: string | null;
  externalId: string | null;
}

export async function fetchJobWithCompany(jobId: number): Promise<JobDataWithCompany | null> {
  const result = await db
    .select({
      id: jobs.id,
      title: jobs.title,
      description: jobs.description,
      companyName: companies.name,
      status: jobs.status,
      location: jobs.location,
      employmentType: jobs.employmentType,
      url: jobs.url,
      externalId: jobs.externalId,
    })
    .from(jobs)
    .innerJoin(companies, eq(jobs.companyId, companies.id))
    .where(eq(jobs.id, jobId))
    .limit(1);

  if (result.length === 0) return null;

  return result[0];
}
