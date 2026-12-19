import type { ReactNode } from "react";

import { Card, CardContent } from "@/components/ui/card";

interface ProfileSectionStateProps {
  profileId: number | null;
  missingMessage: string;
  children: ReactNode;
}

export const ProfileSectionState = ({
  profileId,
  missingMessage,
  children,
}: ProfileSectionStateProps) =>
  profileId ? (
    children
  ) : (
    <Card className="border-border bg-card">
      <CardContent className="p-6">
        <p className="text-sm text-muted-foreground">{missingMessage}</p>
      </CardContent>
    </Card>
  );
