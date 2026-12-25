import { useEffect, useRef } from "react";
import type { ReactNode } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, CheckCircle2, Loader2, Search } from "lucide-react";
import { apiRequest } from "@/lib/queryClient";
import {
  formatHistoricalScanDescription,
  type HistoricalScanSignal,
} from "@/lib/historical-scan-summary";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { trackProductEvent } from "@/lib/productTelemetry";

type HistoricalScan = {
  id: string;
  status: "queued" | "running" | "completed" | "failed";
  requestedAt: string;
  ordersFetched: number;
  matchesFound: number;
  flaggedOrders: number;
  strongerFindings: number;
  reviewFindings: number;
  signals: HistoricalScanSignal[];
  candidateCapExceeded: boolean;
  errorMessage: string | null;
};

export function HistoricalScanCard({ reviewAction }: { reviewAction?: ReactNode }) {
  const queryClient = useQueryClient();
  const invalidatedRun = useRef<string | null>(null);
  const { data: scan, isLoading, isError, isFetching, refetch } = useQuery<HistoricalScan | null>({
    queryKey: ["/api/historical-scan/latest"],
    queryFn: async () => {
      const response = await apiRequest("GET", "/api/historical-scan/latest");
      return response.json();
    },
    refetchInterval: (query) => {
      const status = (query.state.data as HistoricalScan | null | undefined)?.status;
      // Shopify's callback starts the first scan asynchronously, sometimes after our first GET.
      const awaitingStart = query.state.data === null && query.state.dataUpdateCount < 4;
      return status === "queued" || status === "running" || awaitingStart ? 2500 : false;
    },
  });

  const startMutation = useMutation({
    mutationFn: async () => {
      const response = await apiRequest("POST", "/api/historical-scan");
      return response.json();
    },
    onSettled: () => queryClient.invalidateQueries({ queryKey: ["/api/historical-scan/latest"] }),
  });

  useEffect(() => {
    if (scan?.status === "completed" && invalidatedRun.current !== scan.id) {
      invalidatedRun.current = scan.id;
      queryClient.invalidateQueries({ queryKey: ["/api/dashboard/stats"] });
      queryClient.invalidateQueries({ queryKey: ["/api/orders/flagged"] });
      queryClient.invalidateQueries({ queryKey: ["/api/onboarding/status"] });
    }
  }, [queryClient, scan]);

  useEffect(() => {
    if (scan?.status !== "completed") return;

    const statusBucket =
      scan.ordersFetched === 0
        ? "no_orders"
        : scan.matchesFound === 0
          ? "no_matches"
          : "matches_found";

    void trackProductEvent(
      { eventName: "scan_summary_viewed", properties: { statusBucket } },
      `scan:${scan.id}`
    );
  }, [scan?.id, scan?.status, scan?.ordersFetched, scan?.matchesFound]);

  if (isLoading) {
    return <p role="status" className="mb-4 text-sm">Checking scan status…</p>;
  }

  let icon = <Search className="h-5 w-5 text-primary" />;
  let title = "Check your last 60 days of orders";
  let description = "Find orders worth a second look. This one-time scan won’t change Shopify orders or use your plan’s flag allowance.";
  let action: ReactNode = (
    <Button
      size="sm"
      onClick={() => startMutation.mutate()}
      disabled={startMutation.isPending}
    >
      {startMutation.isPending ? "Starting…" : "Start recent-order scan"}
    </Button>
  );

  if (isError) {
    icon = <AlertTriangle className="h-5 w-5 text-amber-600" />;
    title = "Scan status unavailable";
    description = "Check the status again before starting another scan.";
    action = <Button size="sm" variant="outline" disabled={isFetching} onClick={() => refetch()}>Check again</Button>;
  } else if (scan?.status === "queued" || scan?.status === "running") {
    icon = <Loader2 className="h-5 w-5 animate-spin text-primary" />;
    title = scan.status === "queued" ? "60-day scan queued" : "Checking the last 60 days of orders…";
    description = "This page updates automatically. You can leave and come back. The scan won’t change Shopify orders or use your flag allowance.";
    action = null;
  } else if (scan?.status === "completed") {
    icon = <CheckCircle2 className="h-5 w-5 text-green-600" />;
    title = scan.candidateCapExceeded ? "60-day scan: partial results" : "60-day order scan complete";
    if (scan.candidateCapExceeded) icon = <AlertTriangle className="h-5 w-5 text-amber-600" />;
    description = formatHistoricalScanDescription(scan);
    action = scan.flaggedOrders > 0 ? reviewAction : null;
  } else if (scan?.status === "failed") {
    icon = <AlertTriangle className="h-5 w-5 text-amber-600" />;
    title = "We couldn’t complete the recent-order scan";
    description = "Retry the same 60-day window. The scan won’t change Shopify orders.";
    action = (
      <Button
        size="sm"
        variant="outline"
        onClick={() => startMutation.mutate()}
        disabled={startMutation.isPending}
      >
        {startMutation.isPending ? "Retrying…" : "Retry scan"}
      </Button>
    );
  }

  return (
    <Card className="mb-4 border-primary/25 bg-primary/[0.03]" data-testid="scan-card">
      <CardContent className="flex flex-col gap-3 p-4 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex min-w-0 items-start gap-3">
          <div className="mt-0.5" aria-hidden>{icon}</div>
          <div>
            <div role="status" aria-atomic="true">
              <h2 className="text-base font-semibold">{title}</h2>
              <p className="mt-1 text-sm text-muted-foreground">{description}</p>
              {!isError && scan?.status === "completed" && (
                <p className="mt-1 text-xs text-muted-foreground">Initial scan through {new Date(scan.requestedAt).toLocaleDateString()} · No changes to Shopify orders</p>
              )}
            </div>
            {startMutation.isError && !isError && (!scan || scan.status === "failed") && (
              <p role="alert" className="mt-2 text-sm text-destructive">The scan didn’t start. Try again or contact support if this continues.</p>
            )}
            {!isError && scan?.status === "completed" && (
              <details className="mt-2 text-xs text-muted-foreground">
                <summary className="w-fit cursor-pointer font-medium text-foreground">
                  How matching works
                </summary>
                <p className="mt-1 max-w-2xl">
                  The first scan compares email, phone, shipping address and SKU. A matching name can add points. It does not tag orders or count toward your plan limit. Your settings control which details to compare on new orders.
                </p>
              </details>
            )}
          </div>
        </div>
        {action}
      </CardContent>
    </Card>
  );
}
