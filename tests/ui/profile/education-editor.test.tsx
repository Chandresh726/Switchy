import { fireEvent, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { EducationEditor } from "@/components/profile/education-editor";
import { renderWithQueryClient } from "@test/helpers/ui-query";

const { applyResumeSection, createEducation, updateEducation } = vi.hoisted(() => ({
  applyResumeSection: vi.fn().mockResolvedValue({
    added: 2,
    updated: 0,
    unchanged: 0,
    duplicatesSkipped: 0,
    invalidSkipped: 0,
  }),
  createEducation: vi.fn().mockResolvedValue([]),
  updateEducation: vi.fn(),
}));

vi.mock("@/lib/api/clients/profile", () => ({
  applyResumeSection,
  createEducation,
  deleteEducation: vi.fn(),
  updateEducation,
}));

describe("EducationEditor", () => {
  it("places add and cancel actions in the education form header", async () => {
    renderWithQueryClient(<EducationEditor profileId={1} items={[]} />);

    fireEvent.click(await screen.findByRole("button", { name: "Add Education" }));

    const form = screen.getByRole("heading", { name: "Add Education" }).closest("form");
    const buttons = [...(form?.querySelectorAll("button") ?? [])];
    expect(buttons).toHaveLength(2);
    expect(buttons.map((button) => button.textContent?.trim())).toEqual([
      "Add Education",
      "Cancel",
    ]);
  });

  it("saves parsed education without dates as one batch", async () => {
    renderWithQueryClient(
      <EducationEditor
        profileId={1}
        items={[]}
        resumeReview={{
          key: 9,
          review: {
            changes: [
              {
                key: "example university|bs",
                kind: "add",
                currentId: null,
                value: { institution: "Example University", degree: "BS" },
                changedFields: [],
              },
              {
                key: "second university|ms",
                kind: "add",
                currentId: null,
                value: {
                  institution: "Second University",
                  degree: "MS",
                  field: "Systems",
                },
                changedFields: [],
              },
            ],
            unchangedCount: 0,
            duplicateCount: 0,
            invalidCount: 0,
          },
        }}
      />
    );

    const saveButton = await screen.findByRole("button", { name: "Save Changes" });
    expect(saveButton.closest('[data-slot="card-header"]')).not.toBeNull();
    expect(saveButton.closest('[data-slot="card-footer"]')).toBeNull();
    fireEvent.click(saveButton);

    await waitFor(() => {
      expect(applyResumeSection).toHaveBeenCalledOnce();
    });
    expect(applyResumeSection).toHaveBeenCalledWith({
      section: "education",
      profileId: 1,
      items: [
        { institution: "Example University", degree: "BS" },
        {
          institution: "Second University",
          degree: "MS",
          field: "Systems",
        },
      ],
    });
  });

  it("edits another field on a no-date education without inventing a date", async () => {
    updateEducation.mockResolvedValueOnce({ id: 7 });
    const { container } = renderWithQueryClient(
      <EducationEditor
        profileId={1}
        items={[
          {
            id: 7,
            profileId: 1,
            institution: "Original University",
            degree: "BS",
            field: null,
            startDate: "",
            endDate: null,
            gpa: null,
            honors: null,
          },
        ]}
      />
    );

    await screen.findByText("Original University");
    const degree = screen.getByText("BS");
    expect(degree.className).toContain("text-sm");
    const educationCard = screen.getByText("Original University").closest(".group");
    const editButton = educationCard?.querySelector("button");
    expect(editButton).not.toBeNull();
    fireEvent.click(editButton!);
    const institution = container.querySelector<HTMLInputElement>("#institution");
    expect(institution).not.toBeNull();
    fireEvent.change(institution!, { target: { value: "Renamed University" } });

    const editForm = screen.getByRole("heading", { name: "Edit Education" }).closest("form");
    const editButtons = [...(editForm?.querySelectorAll("button") ?? [])];
    expect(editButtons).toHaveLength(2);
    expect(editButtons.map((button) => button.textContent?.trim())).toEqual([
      "Save Changes",
      "Cancel",
    ]);

    fireEvent.click(screen.getByRole("button", { name: "Save Changes" }));

    await waitFor(() => {
      expect(updateEducation).toHaveBeenCalledOnce();
    });
    expect(updateEducation).toHaveBeenCalledWith(7, expect.objectContaining({
      institution: "Renamed University",
      startDate: null,
    }));
  });

  it("prompts to save basic information when no profile exists yet", () => {
    renderWithQueryClient(<EducationEditor profileId={null} items={[]} />);

    expect(screen.getByText("Save your basic information first to add education.")).toBeTruthy();
  });

  it("renders aggregate items passed from the profile page", () => {
    renderWithQueryClient(
      <EducationEditor
        profileId={1}
        items={[
          {
            id: 10,
            profileId: 1,
            institution: "Aggregate University",
            degree: "B.S.",
            field: "Computer Science",
            startDate: "2020-09",
            endDate: "2024-06",
            gpa: null,
            honors: null,
          },
        ]}
      />
    );

    expect(screen.getByText("Aggregate University")).toBeTruthy();
  });
});
