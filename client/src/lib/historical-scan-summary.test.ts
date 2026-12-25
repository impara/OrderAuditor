import { describe, expect, it } from "vitest";
import { formatHistoricalScanDescription } from "./historical-scan-summary";

const completedScan = {
  ordersFetched: 120,
  matchesFound: 4,
  flaggedOrders: 14,
  strongerFindings: 3,
  reviewFindings: 11,
  signals: ["email", "address", "name"] as const,
  candidateCapExceeded: false,
};

describe("formatHistoricalScanDescription", () => {
  it("explains mixed findings without calling them confirmed duplicates", () => {
    const description = formatHistoricalScanDescription(completedScan);

    expect(description).toContain("120 orders checked · 14 still flagged from this scan.");
    expect(description).not.toContain("duplicate-looking groups");
    expect(description).toContain("3 strong matches · 11 need review.");
    expect(description).not.toContain("Signals found:");
    expect(description.toLowerCase()).not.toContain("confirmed duplicate");
  });

  it("handles a completed scan with no findings", () => {
    const description = formatHistoricalScanDescription({
      ...completedScan,
      matchesFound: 0,
      flaggedOrders: 0,
      strongerFindings: 0,
      reviewFindings: 0,
      signals: [],
    });

    expect(description).toBe("120 orders checked · none flagged.");
  });

  it("uses singular order and review wording", () => {
    const description = formatHistoricalScanDescription({
      ...completedScan,
      ordersFetched: 1,
      flaggedOrders: 1,
      strongerFindings: 0,
      reviewFindings: 1,
    });

    expect(description).toBe("1 order checked · 1 still flagged from this scan. 1 needs review.");
  });

  it("includes the partial-check warning when the candidate cap was reached", () => {
    expect(
      formatHistoricalScanDescription({
        ...completedScan,
        candidateCapExceeded: true,
      })
    ).toContain("High-volume periods were partially checked");
  });

  it("distinguishes no orders from no matches and preserves incomplete coverage", () => {
    const empty = { ...completedScan, flaggedOrders: 0, matchesFound: 0 };
    expect(formatHistoricalScanDescription({ ...empty, ordersFetched: 0 })).toContain("No orders were available");
    expect(formatHistoricalScanDescription({ ...empty, candidateCapExceeded: true })).toContain("partially checked");
  });

  it("does not erase original findings when the open list is empty or unavailable", () => {
    const result = formatHistoricalScanDescription({ ...completedScan, flaggedOrders: 0 });
    expect(result).toContain("4 groups of similar orders found");
    expect(result).not.toContain("none flagged");
  });
});
