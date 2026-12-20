"use client";

import { useState } from "react";

import { cn } from "@/lib/utils";

interface CompanyLogoProps {
  name?: string | null;
  logoUrl?: string | null;
  className?: string;
  imageClassName?: string;
  fallbackClassName?: string;
}

export const CompanyLogo = ({
  name,
  logoUrl,
  className,
  imageClassName,
  fallbackClassName,
}: CompanyLogoProps) => {
  const [failedUrl, setFailedUrl] = useState<string | null>(null);

  if (logoUrl && logoUrl !== failedUrl) {
    return (
      // eslint-disable-next-line @next/next/no-img-element
      <img
        key={logoUrl}
        src={logoUrl}
        alt={name || "Company"}
        className={cn("bg-muted object-contain", className, imageClassName)}
        onError={() => setFailedUrl(logoUrl)}
      />
    );
  }

  return (
    <div
      aria-hidden="true"
      className={cn("flex items-center justify-center bg-muted text-muted-foreground", className, fallbackClassName)}
    >
      {(name || "?").charAt(0).toUpperCase()}
    </div>
  );
};
