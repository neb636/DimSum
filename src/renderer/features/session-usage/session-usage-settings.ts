import { z } from "zod";

export const FEATURE_ID = "session-usage";
const settingsSchema = z.object({ downloadPrices: z.boolean().catch(true) }).catch({ downloadPrices: true });

export function sessionUsageSettings(featureSettings: Record<string, unknown> | undefined): z.infer<typeof settingsSchema> {
  return settingsSchema.parse(featureSettings?.[FEATURE_ID] ?? {});
}
