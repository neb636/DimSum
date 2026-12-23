import { z } from "zod";

export const reviewSettingsSchema = z.strictObject({
  providerId: z.string().min(1).max(100),
  model: z.string().min(1).max(100),
  effort: z.string().min(1).max(20).optional(),
  rounds: z.number().int().min(1).max(5),
});

export type ReviewSettings = z.infer<typeof reviewSettingsSchema>;
export interface CodeFinding {
  severity: "P1" | "P2" | "P3";
  path: string;
  line: number;
  title: string;
  evidence: string;
  fix: string;
}
export interface SessionReview {
  settings: ReviewSettings;
  phase: "requested" | "running" | "clean" | "findings" | "partial" | "skipped" | "cancelled" | "failed" | "missed" | "stale";
  message: string;
  round: number;
  startedAt?: number;
  elapsedMs: number;
  files: number;
  findings: CodeFinding[];
}
