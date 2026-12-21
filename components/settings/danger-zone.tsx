"use client";

import { AlertTriangle, FileX, Sparkles, Trash2 } from "lucide-react";

import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { Label } from "@/components/ui/label";

interface DangerZoneProps {
  onClearAIContent: () => void;
  onClearMatchData: () => void;
  onClearJobs: () => void;
}

const dangerButtonClass =
  "w-48 justify-center border-red-900/40 text-red-400 hover:bg-red-950/40 hover:text-red-300 hover:border-red-900/60";

interface DangerActionRowProps {
  title: string;
  description: string;
  buttonLabel: string;
  icon: React.ComponentType;
  dialogTitle: string;
  deletedItems: string[];
  preservedNote: string;
  confirmLabel: string;
  onConfirm: () => void;
  withDivider?: boolean;
}

function DangerActionRow({
  title,
  description,
  buttonLabel,
  icon: Icon,
  dialogTitle,
  deletedItems,
  preservedNote,
  confirmLabel,
  onConfirm,
  withDivider = false,
}: DangerActionRowProps) {
  return (
    <div
      className={
        withDivider
          ? "flex items-center justify-between gap-6 pt-6 border-t border-border"
          : "flex items-center justify-between gap-6"
      }
    >
      <div className="flex-1 min-w-0 space-y-1">
        <Label className="text-sm">{title}</Label>
        <p className="text-xs text-muted-foreground">{description}</p>
      </div>
      <AlertDialog>
        <AlertDialogTrigger asChild>
          <Button variant="outline" className={dangerButtonClass}>
            <Icon />
            {buttonLabel}
          </Button>
        </AlertDialogTrigger>
        <AlertDialogContent showCloseButton>
          <AlertDialogHeader>
            <AlertDialogTitle>{dialogTitle}</AlertDialogTitle>
            <AlertDialogDescription className="space-y-2" asChild>
              <div>
                <p>This action will permanently delete:</p>
                <ul className="list-disc list-inside text-muted-foreground ml-2">
                  {deletedItems.map((item) => (
                    <li key={item}>{item}</li>
                  ))}
                </ul>
                <p className="mt-2 font-medium text-foreground/80">{preservedNote}</p>
              </div>
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogAction
              className="w-full bg-red-600 hover:bg-red-700 text-foreground"
              onClick={onConfirm}
            >
              {confirmLabel}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

export function DangerZone({ onClearAIContent, onClearMatchData, onClearJobs }: DangerZoneProps) {
  return (
    <Card className="border-border bg-card/70 rounded-xl">
      <CardHeader>
        <div className="flex items-center gap-2">
          <AlertTriangle className="h-5 w-5 text-red-500" />
          <CardTitle className="text-base text-red-500">Danger Zone</CardTitle>
        </div>
        <CardDescription>Destructive actions that cannot be undone.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-6">
        <DangerActionRow
          title="Delete AI Generated Content"
          description="Permanently removes all AI-generated cover letters, referral messages, and recruiter follow-ups. Job listings and match data are preserved."
          buttonLabel="Delete AI Content"
          icon={FileX}
          dialogTitle="Delete All AI Generated Content?"
          deletedItems={[
            "All generated cover letters",
            "All generated referral messages",
            "All recruiter follow-up messages",
            "Generation history and variants",
          ]}
          preservedNote="Your job listings, match scores, and company data will NOT be deleted."
          confirmLabel="Yes, Delete Content"
          onConfirm={onClearAIContent}
        />

        <DangerActionRow
          title="Delete Match History"
          description="Permanently removes all match scores and AI reasoning. Job listings are preserved."
          buttonLabel="Delete Match Data"
          icon={Sparkles}
          dialogTitle="Delete All Match History?"
          deletedItems={[
            "All AI match scores and confidence levels",
            "Generated match reasoning and analysis",
            "Historical records of match runs",
          ]}
          preservedNote="Your scraped job listings and company data will NOT be deleted."
          confirmLabel="Yes, Delete History"
          onConfirm={onClearMatchData}
          withDivider
        />

        <DangerActionRow
          title="Delete All Jobs"
          description="Permanently removes all scraped jobs and their associated data. Companies remain tracked."
          buttonLabel="Delete Jobs"
          icon={Trash2}
          dialogTitle="Delete All Jobs"
          deletedItems={[
            "All scraped job postings",
            "Match scores and AI reasoning for jobs",
            "AI-generated cover letters, referrals, and recruiter follow-ups",
          ]}
          preservedNote="Your tracked companies will NOT be deleted."
          confirmLabel="Yes, Delete All"
          onConfirm={onClearJobs}
          withDivider
        />
      </CardContent>
    </Card>
  );
}
