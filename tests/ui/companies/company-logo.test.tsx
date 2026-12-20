import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it } from "vitest";

import { CompanyLogo } from "@/components/companies/company-logo";

it("shows the company initial when a logo fails and accepts a replacement URL", () => {
  const { rerender } = render(
    <CompanyLogo name="Hopper" logoUrl="https://example.com/old.png" />
  );

  fireEvent.error(screen.getByRole("img", { name: "Hopper" }));
  expect(screen.queryByRole("img")).toBeNull();
  expect(screen.getByText("H")).toBeTruthy();

  rerender(<CompanyLogo name="Hopper" logoUrl="https://example.com/new.png" />);
  expect(screen.getByRole("img", { name: "Hopper" }).getAttribute("src")).toBe(
    "https://example.com/new.png"
  );
  expect(screen.queryByText("H")).toBeNull();
});
