export type HistoricalScanSignal = "email" | "phone" | "address" | "name" | "sku";

export interface HistoricalScanDescriptionInput {
  ordersFetched: number;
  matchesFound: number;
  flaggedOrders: number;
  strongerFindings: number;
  reviewFindings: number;
  signals: readonly HistoricalScanSignal[];
  candidateCapExceeded: boolean;
}

function plural(value: number, singular: string, pluralForm = `${singular}s`): string {
  return value === 1 ? singular : pluralForm;
}

export function formatHistoricalScanDescription(
  scan: HistoricalScanDescriptionInput
): string {
  const checkedLabel = `${scan.ordersFetched} ${plural(scan.ordersFetched, "order")} checked`;
  const coverage = scan.candidateCapExceeded
    ? " High-volume periods were partially checked."
    : "";

  if (scan.ordersFetched === 0) {
    return `No orders were available to check in the last 60 days.${coverage}`;
  }

  if (scan.flaggedOrders === 0) {
    // The scan retains its original group count after flags are dismissed.
    const result = scan.matchesFound > 0
      ? `${scan.matchesFound} ${plural(scan.matchesFound, "group")} of similar orders found.`
      : "none flagged.";
    return `${checkedLabel} · ${result}${coverage}`;
  }

  let description = `${checkedLabel} · ${scan.flaggedOrders} still flagged from this scan.`;

  const confidenceParts: string[] = [];
  if (scan.strongerFindings > 0) {
    confidenceParts.push(
      `${scan.strongerFindings} strong ${plural(scan.strongerFindings, "match", "matches")}`
    );
  }
  if (scan.reviewFindings > 0) {
    confidenceParts.push(
      `${scan.reviewFindings} ${scan.reviewFindings === 1 ? "needs" : "need"} review`
    );
  }
  if (confidenceParts.length > 0) {
    description += ` ${confidenceParts.join(" · ")}.`;
  }

  return description + coverage;
}
