"use client";

import type { Dispatch, FormEvent, SetStateAction } from "react";

import { Calendar, GraduationCap, Plus } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Separator } from "@/components/ui/separator";
import {
  applyResumeSection,
  createEducation,
  deleteEducation,
  updateEducation,
} from "@/lib/api/clients/profile";
import type { Education } from "@/lib/api/contracts/profile";
import type { ResumeEducationInput, ResumeSectionReview } from "@/lib/profile/resume-review";
import { queryKeys } from "@/lib/query-keys";

import { ProfileEntryCard, ProfileEntryFormShell, ResumeReviewChangeRow } from "./profile-entry-chrome";
import { ProfileSectionState } from "./profile-section-state";
import { ResumeReviewActions, ResumeReviewBanner } from "./resume-review-actions";
import { useProfileEntryCrud } from "./use-profile-entry-crud";
import { useResumeSectionReview } from "./use-resume-section-review";

interface EducationFormData {
  institution: string;
  degree: string;
  field: string;
  startDate: string;
  endDate: string;
  gpa: string;
  honors: string;
}

interface EducationEditorProps {
  profileId: number | null;
  items: Education[];
  resumeReview?: {
    key: number;
    review: ResumeSectionReview<ResumeEducationInput>;
  };
  onReviewResolved?: () => void;
}

const EMPTY_FORM: EducationFormData = {
  institution: "",
  degree: "",
  field: "",
  startDate: "",
  endDate: "",
  gpa: "",
  honors: "",
};

function EducationForm({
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
  formData: EducationFormData;
  setFormData: Dispatch<SetStateAction<EducationFormData>>;
}) {
  return (
    <ProfileEntryFormShell
      onSubmit={onSubmit}
      onCancel={onCancel}
      isEdit={isEdit}
      isPending={isPending}
      editTitle="Edit Education"
      addTitle="Add Education"
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <div className="space-y-2">
          <Label htmlFor="institution">Institution *</Label>
          <Input
            id="institution"
            value={formData.institution}
            onChange={(event) => setFormData((current) => ({ ...current, institution: event.target.value }))}
            required
            placeholder="Stanford University"
          />
        </div>

        <div className="space-y-2">
          <Label htmlFor="degree">Degree *</Label>
          <Input
            id="degree"
            value={formData.degree}
            onChange={(event) => setFormData((current) => ({ ...current, degree: event.target.value }))}
            required
            placeholder="Bachelor of Science"
          />
        </div>

        <div className="space-y-2">
          <Label htmlFor="field">Field of Study</Label>
          <Input
            id="field"
            value={formData.field}
            onChange={(event) => setFormData((current) => ({ ...current, field: event.target.value }))}
            placeholder="Computer Science"
          />
        </div>

        <div className="grid grid-cols-2 gap-2">
          <div className="space-y-2">
            <Label htmlFor="educationStartDate">Start Date</Label>
            <Input
              id="educationStartDate"
              value={formData.startDate}
              onChange={(event) => setFormData((current) => ({ ...current, startDate: event.target.value }))}
              placeholder="Sep 2018"
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="educationEndDate">End Date</Label>
            <Input
              id="educationEndDate"
              value={formData.endDate}
              onChange={(event) => setFormData((current) => ({ ...current, endDate: event.target.value }))}
              placeholder="Jun 2022"
            />
          </div>
        </div>

        <div className="space-y-2">
          <Label htmlFor="gpa">GPA</Label>
          <Input
            id="gpa"
            value={formData.gpa}
            onChange={(event) => setFormData((current) => ({ ...current, gpa: event.target.value }))}
            placeholder="3.8 / 4.0"
          />
        </div>

        <div className="space-y-2">
          <Label htmlFor="honors">Honors</Label>
          <Input
            id="honors"
            value={formData.honors}
            onChange={(event) => setFormData((current) => ({ ...current, honors: event.target.value }))}
            placeholder="Magna Cum Laude, Dean's List"
          />
        </div>
      </div>
    </ProfileEntryFormShell>
  );
}

export function EducationEditor({
  profileId,
  items: educationList,
  resumeReview,
  onReviewResolved,
}: EducationEditorProps) {
  const crud = useProfileEntryCrud<Education, EducationFormData>({
    profileId,
    sectionLabel: "education",
    queryKey: queryKeys.profile.education(profileId),
    emptyForm: EMPTY_FORM,
    toFormData: (item) => ({
      institution: item.institution,
      degree: item.degree,
      field: item.field || "",
      startDate: item.startDate,
      endDate: item.endDate || "",
      gpa: item.gpa || "",
      honors: item.honors || "",
    }),
    createItem: (data, id) => createEducation([{
      ...data,
      profileId: id,
      startDate: data.startDate || null,
      endDate: data.endDate || null,
      gpa: data.gpa || null,
      honors: data.honors || null,
    }]),
    updateItem: (id, data) => updateEducation(id, {
      ...data,
      startDate: data.startDate || null,
      endDate: data.endDate || null,
      gpa: data.gpa || null,
      honors: data.honors || null,
    }),
    deleteItem: deleteEducation,
  });

  const { pendingChanges, isPending: reviewPending, applyReview, revertReview, removePendingChange } = useResumeSectionReview<ResumeEducationInput>({
    profileId, section: "education", review: resumeReview, onResolved: onReviewResolved,
    apply: (items, id) => applyResumeSection({ section: "education", profileId: id, items }),
  });

  return (
    <ProfileSectionState profileId={profileId} missingMessage="Save your basic information first to add education.">
      <Card className="border-border bg-card">
        <CardHeader>
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-blue-500/10">
              <GraduationCap className="h-5 w-5 text-blue-500" />
            </div>
            <CardTitle className="text-lg font-medium text-foreground">Education</CardTitle>
          </div>
          <ResumeReviewActions
            changes={pendingChanges} unchangedCount={resumeReview?.review.unchangedCount}
            isPending={reviewPending} onRevert={revertReview} onApply={applyReview}
            className="bg-blue-600 hover:bg-blue-500"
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
                ignoreLabel={`Ignore ${change.value.degree} at ${change.value.institution}`}
                onIgnore={() => removePendingChange(change.key)}
              >
                <span className="font-medium text-emerald-700 dark:text-emerald-300">
                  {change.value.degree}
                </span>
                {change.value.field ? (
                  <span className="text-emerald-600 dark:text-emerald-400"> in {change.value.field}</span>
                ) : null}
                <span className="text-emerald-600 dark:text-emerald-400"> at {change.value.institution}</span>
              </ResumeReviewChangeRow>
            ))}
          </ResumeReviewBanner>

          {crud.editingId ? (
            <EducationForm
              onSubmit={crud.handleEditSubmit}
              onCancel={crud.cancelEditing}
              isEdit
              isPending={crud.isUpdatePending}
              formData={crud.formData}
              setFormData={crud.setFormData}
            />
          ) : null}

          {educationList.map((item) => (
            <ProfileEntryCard
              key={item.id}
              isEditing={crud.editingId === item.id}
              onEdit={() => crud.startEditing(item)}
              onDelete={() => crud.deleteItem(item.id)}
            >
              <h4 className="text-sm font-medium text-foreground">
                {item.degree}
                {item.field ? (
                  <span className="font-normal text-foreground/80"> in {item.field}</span>
                ) : null}
              </h4>
              <div className="flex items-center gap-4 text-sm text-muted-foreground">
                <span>{item.institution}</span>
                <span className="flex items-center gap-1">
                  <Calendar className="h-3.5 w-3.5" />
                  {item.startDate || "Unknown"} - {item.endDate || "Present"}
                </span>
              </div>
              <div className="flex gap-4 text-sm text-muted-foreground">
                {item.gpa ? <span>GPA: {item.gpa}</span> : null}
                {item.honors ? <span>Honors: {item.honors}</span> : null}
              </div>
            </ProfileEntryCard>
          ))}

          {crud.isAdding ? (
            <EducationForm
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
              Add Education
            </Button>
          ) : null}
        </CardContent>
      </Card>
    </ProfileSectionState>
  );
}
