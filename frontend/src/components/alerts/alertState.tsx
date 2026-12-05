import { Badge } from "@/components/ui";
import { api } from "@/lib/api";
import { localStamp } from "@/lib/format";

export const ALERT_STATES: Record<string, { label: string; tone: "danger" | "success" | "warning" | "neutral" }> = {
  ok: { label: "OK", tone: "success" },
  triggered: { label: "Triggered", tone: "danger" },
  error: { label: "Error", tone: "warning" },
  unknown: { label: "Not run", tone: "neutral" },
};

/** Status pill used on the alerts list and the alert page. */
export function AlertStatus({ state }: { state: string }) {
  const s = ALERT_STATES[state] ?? ALERT_STATES.unknown;
  return <Badge tone={s.tone}>{s.label}</Badge>;
}

/** Creates an empty alert named like the product does ("New Alert <timestamp>") and opens its editor. */
export async function createDraftAlert() {
  const stamp = localStamp();
  return api.alerts.create({
    name: `New Alert ${stamp}`,
    sql: "SELECT 1 AS value",
    column_name: "value",
    operator: ">",
    threshold: "0",
    paused: true,
  });
}
