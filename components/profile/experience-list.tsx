"use client";

import type { Dispatch, FormEvent, SetStateAction } from "react";

import { Briefcase, Building2, Calendar, MapPin, Plus } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Separator } from "@/components/ui/separator";
import { Textarea } from "@/components/ui/textarea";
import {
  applyResumeSection,
  createExperience,
  deleteExperience,
  updateExperience,
} from "@/lib/api/clients/profile";
import type { Experience } from "@/lib/api/contracts/profile";
import type { ResumeExperienceInput, ResumeSectionReview } from "@/lib/profile/resume-review";
import { queryKeys } from "@/lib/query-keys";

import { ProfileEntryCard, ProfileEntryFormShell, ResumeReviewChangeRow } from "./profile-entry-chrome";
import { ProfileSectionState } from "./profile-section-state";
import { ResumeReviewActions, ResumeReviewBanner } from "./resume-review-actions";
import { useProfileEntryCrud } from "./use-profile-entry-crud";
import { useResumeSectionReview } from "./use-resume-section-review";

interface ExperienceFormData {
  company: string;
  title: string;
  location: string;
  startDate: string;
  endDate: string;
  description: string;
}

interface ExperienceListProps {
  profileId: number | null;
  items: Experience[];
  resumeReview?: {
    key: number;
    review: ResumeSectionReview<ResumeExperienceInput>;
  };
  onReviewResolved?: () => void;
}

const EMPTY_FORM: ExperienceFormData = {
  company: "",
  title: "",
  location: "",
  startDate: "",
  endDate: "",
  description: "",
};

function ExperienceForm({
  onSubmit,
  onCancel,
  isEdit,
  isPending,
  formData,
  setFormData,
}: {
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
  onCancel: () => void;
  isEdit: boolean;
  isPending: boolean;
  formData: ExperienceFormData;
  setFormData: Dispatch<SetStateAction<ExperienceFormData>>;
}) {
  return (
    <ProfileEntryFormShell
      onSubmit={onSubmit}
      onCancel={onCancel}
      isEdit={isEdit}
      isPending={isPending}
      editTitle="Edit Experience"
      addTitle="Add Experience"
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <div className="space-y-2">
          <Label htmlFor="title">Job Title *</Label>
          <Input
            id="title"
            value={formData.title}
            onChange={(event) => setFormData((current) => ({ ...current, title: event.target.value }))}
            required
            placeholder="Senior Software Engineer"
          />
        </div>

        <div className="space-y-2">
          <Label htmlFor="company">Company *</Label>
          <Input
            id="company"
            value={formData.company}
            onChange={(event) => setFormData((current) => ({ ...current, company: event.target.value }))}
            required
            placeholder="Acme Inc"
          />
        </div>

        <div className="space-y-2">
          <Label htmlFor="location">Location</Label>
          <Input
            id="location"
            value={formData.location}
            onChange={(event) => setFormData((current) => ({ ...current, location: event.target.value }))}
            placeholder="San Francisco, CA"
          />
        </div>

        <div className="grid grid-cols-2 gap-2">
          <div className="space-y-2">
            <Label htmlFor="startDate">Start Date *</Label>
            <Input
              id="startDate"
              value={formData.startDate}
              onChange={(event) => setFormData((current) => ({ ...current, startDate: event.target.value }))}
              required
              placeholder="Jan 2022"
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="endDate">End Date</Label>
            <Input
              id="endDate"
              value={formData.endDate}
              onChange={(event) => setFormData((current) => ({ ...current, endDate: event.target.value }))}
              placeholder="Present"
            />
          </div>
        </div>
      </div>

      <div className="space-y-2">
        <Label htmlFor="description">Description</Label>
        <Textarea
          id="description"
          value={formData.description}
          onChange={(event) => setFormData((current) => ({ ...current, description: event.target.value }))}
          rows={3}
          placeholder="Describe your role and responsibilities..."
        />
      </div>
    </ProfileEntryFormShell>
  );
}

export function ExperienceList({
  profileId,
  items: experiences,
  resumeReview,
  onReviewResolved,
}: ExperienceListProps) {
  const crud = useProfileEntryCrud<Experience, ExperienceFormData>({
    profileId,
    sectionLabel: "experience",
    queryKey: queryKeys.profile.experience(profileId),
    emptyForm: EMPTY_FORM,
    toFormData: (item) => ({
      company: item.company,
      title: item.title,
      location: item.location || "",
      startDate: item.startDate,
      endDate: item.endDate || "",
      description: item.description || "",
    }),
    createItem: (data, id) => createExperience({ ...data, profileId: id, endDate: data.endDate || null }),
    updateItem: (id, data) => updateExperience(id, { ...data, endDate: data.endDate || null }),
    deleteItem: deleteExperience,
  });

  const { pendingChanges, isPending: reviewPending, applyReview, revertReview, removePendingChange } = useResumeSectionReview<ResumeExperienceInput>({
    profileId, section: "experience", review: resumeReview, onResolved: onReviewResolved,
    apply: (items, id) => applyResumeSection({ section: "experience", profileId: id, items }),
  });

  return (
    <ProfileSectionState profileId={profileId} missingMessage="Save your basic information first to add work experience.">
      <Card className="border-border bg-card">
        <CardHeader>
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-amber-500/10">
              <Briefcase className="h-5 w-5 text-amber-500" />
            </div>
            <CardTitle className="text-lg font-medium text-foreground">Work Experience</CardTitle>
          </div>
          <ResumeReviewActions
            changes={pendingChanges} unchangedCount={resumeReview?.review.unchangedCount}
            isPending={reviewPending} onRevert={revertReview} onApply={applyReview}
            className="bg-amber-600 hover:bg-amber-500"
          />
        </CardHeader>
        <Separator />
        <CardContent className="space-y-4">
          <ResumeReviewBanner count={pendingChanges.length} className="space-y-2">
            {pendingChanges.map((change) => (
              <ResumeReviewChangeRow
                key={change.key}
                kind={change.kind}
                changedFields={change.changedFields}
                ignoreLabel={`Ignore ${change.value.title} at ${change.value.company}`}
                onIgnore={() => removePendingChange(change.key)}
              >
                <span className="font-medium text-emerald-700 dark:text-emerald-300">
                  {change.value.title}
                </span>
                <span className="text-emerald-600 dark:text-emerald-400"> at {change.value.company}</span>
              </ResumeReviewChangeRow>
            ))}
          </ResumeReviewBanner>

          {crud.editingId ? (
            <ExperienceForm
              onSubmit={crud.handleEditSubmit}
              onCancel={crud.cancelEditing}
              isEdit
              isPending={crud.isUpdatePending}
              formData={crud.formData}
              setFormData={crud.setFormData}
            />
          ) : null}

          {experiences.map((item) => (
            <ProfileEntryCard
              key={item.id}
              isEditing={crud.editingId === item.id}
              onEdit={() => crud.startEditing(item)}
              onDelete={() => crud.deleteItem(item.id)}
            >
              <h4 className="text-sm font-medium text-foreground">{item.title}</h4>
              <div className="flex items-center gap-4 text-sm text-muted-foreground">
                <span className="flex items-center gap-1">
                  <Building2 className="h-3.5 w-3.5" />
                  {item.company}
                </span>
                {item.location ? (
                  <span className="flex items-center gap-1">
                    <MapPin className="h-3.5 w-3.5" />
                    {item.location}
                  </span>
                ) : null}
                <span className="flex items-center gap-1">
                  <Calendar className="h-3.5 w-3.5" />
                  {item.startDate} - {item.endDate || "Present"}
                </span>
              </div>
              {item.description ? (
                <p className="mt-2 whitespace-pre-wrap text-xs leading-relaxed text-foreground/80">
                  {item.description}
                </p>
              ) : null}
            </ProfileEntryCard>
          ))}

          {crud.isAdding ? (
            <ExperienceForm
              onSubmit={crud.handleAddSubmit}
              onCancel={crud.cancelAdding}
              isEdit={false}
              isPending={crud.isAddPending}
              formData={crud.formData}
              setFormData={crud.setFormData}
            />
          ) : !crud.editingId ? (
            <Button variant="outline" className="w-full" onClick={crud.startAdding}>
              <Plus className="h-4 w-4" />
              Add Work Experience
            </Button>
          ) : null}
        </CardContent>
      </Card>
    </ProfileSectionState>
  );
}
