import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger } from "@/components/ui/alert-dialog";
import { Sheet, SheetContent, SheetTrigger } from "@/components/ui/sheet";
import { useToast } from "@/hooks/use-toast";
import { AlertCircle, DollarSign, Clock, Flag, Package, MapPin, Mail, Phone, Calendar, X, ChevronLeft, ChevronRight, CheckCircle2, ArrowRight, Info } from "lucide-react";
import type { Order, DashboardStats } from "@shared/schema";
import { format } from "date-fns";
import { useEffect, useState } from "react";
import { apiRequest } from "@/lib/queryClient";
import { Header } from "@/components/Header";
import { QuotaWarningBanner } from "@/components/QuotaWarningBanner";
import { HistoricalScanCard } from "@/components/HistoricalScanCard";
import { ReviewPromptBanner } from "@/components/ReviewPromptBanner";
import { OnboardingChecklist, isOnboardingFullyHealthy, type OnboardingStatus } from "@/components/OnboardingChecklist";
import { trackProductEvent } from "@/lib/productTelemetry";

const FLAGGED_ORDERS_PAGE_SIZE = 50;

function StatsCard({
  title,
  value,
  icon: Icon,
  context,
}: {
  title: string;
  value: string | number;
  icon: any;
  context: string;
}) {
  return (
    <Card data-testid={`card-stat-${title.toLowerCase().replace(/\s+/g, '-')}`} className="overflow-hidden">
      <CardHeader className="flex flex-row items-center justify-between gap-2 space-y-0 pb-2 p-4">
        <CardTitle className="text-xs font-medium leading-tight text-muted-foreground sm:text-sm">
          {title}
        </CardTitle>
        <Icon className="h-4 w-4 text-muted-foreground shrink-0" />
      </CardHeader>
      <CardContent className="p-4 pt-0">
        <div className="text-xl sm:text-2xl font-bold text-foreground">{value}</div>
        <p className="mt-1 text-xs text-muted-foreground">{context}</p>
      </CardContent>
    </Card>
  );
}

function ReviewScoreBadge({ score }: { score: number }) {
  const title = "Rule score from matched criteria; this is not a fraud probability.";

  if (score >= 90) {
    return <Badge className="whitespace-nowrap bg-orange-700 text-white hover:bg-orange-700/90" title={title} data-testid="badge-confidence-high">Strong match · {score}/100</Badge>;
  } else if (score >= 70) {
    return <Badge className="whitespace-nowrap bg-amber-500 text-amber-950 hover:bg-amber-500/90" title={title} data-testid="badge-confidence-medium">Review match · {score}/100</Badge>;
  }
  return <Badge variant="secondary" className="whitespace-nowrap" title={title} data-testid="badge-confidence-low">Below threshold · {score}/100</Badge>;
}

function MonitoringActiveBanner({
  status,
  stats,
}: {
  status?: OnboardingStatus;
  stats?: DashboardStats;
}) {
  if (!status || !isOnboardingFullyHealthy(status)) return null;

  const ordersCheckedLabel =
    status.totalOrdersProcessed === 1
      ? "1 order checked"
      : `${status.totalOrdersProcessed} orders checked`;
  const reviewButtonLabel = stats?.totalFlagged === 1
    ? "Review 1 order"
    : `Review ${stats?.totalFlagged ?? 0} orders`;
  const hasFlags = Boolean(stats?.totalFlagged);

  return (
    <Card className="mb-6 border-green-200 bg-green-50/70 dark:border-green-900/50 dark:bg-green-950/20">
      <CardContent className="flex flex-col gap-4 p-4 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex items-center gap-3">
          <CheckCircle2 className="h-5 w-5 shrink-0 text-green-600" />
          <div>
            <h2 className="text-sm font-semibold text-foreground">Connected and checking new orders</h2>
            <p className="text-xs text-muted-foreground">
              {ordersCheckedLabel} in total · {hasFlags ? `${stats?.totalFlagged} ${stats?.totalFlagged === 1 ? "order needs" : "orders need"} review` : "No duplicate-looking matches found"}
            </p>
          </div>
        </div>
        {hasFlags ? (
          <Button size="sm" asChild data-testid="button-review-flagged-orders">
            <a href="#flagged-orders">
              {reviewButtonLabel}
              <ArrowRight className="ml-2 h-4 w-4" />
            </a>
          </Button>
        ) : (
          <Badge variant="secondary" className="w-fit text-xs">
            Live · No matches found
          </Badge>
        )}
      </CardContent>
    </Card>
  );
}

function EmptyState({ ordersChecked }: { ordersChecked?: number }) {
  const hasCheckedOrders = typeof ordersChecked === "number" && ordersChecked > 0;
  const emptyStateCopy = hasCheckedOrders
    ? `${ordersChecked} ${ordersChecked === 1 ? "order" : "orders"} checked so far. That's good. We're watching new orders as they arrive.`
    : "Waiting for your first order. We'll check it automatically when it arrives.";

  return (
    <Card className="mt-4 border-dashed">
      <CardContent className="flex flex-col items-center justify-center py-16 px-4">
        <div className="rounded-full bg-muted p-4 mb-4">
          <Package className="h-8 w-8 text-muted-foreground" />
        </div>
        <h3 className="text-lg font-semibold mb-2">No duplicate-looking orders found</h3>
        <p className="text-sm text-muted-foreground text-center max-w-md mb-4">
          {emptyStateCopy}
        </p>
        <Button variant="outline" asChild data-testid="button-adjust-settings">
          <a href={`/settings${window.location.search}`}>Review detection criteria</a>
        </Button>
      </CardContent>
    </Card>
  );
}

function DetectionGuide() {
  return (
    <Card className="mb-4 border-primary/15 bg-primary/[0.025]" data-testid="card-detection-guide">
      <CardContent className="p-4">
        <div className="flex items-start gap-3">
          <Info className="mt-0.5 h-4 w-4 shrink-0 text-primary" />
          <div className="space-y-1">
            <h2 className="text-sm font-semibold">How flags are decided</h2>
            <p className="text-xs leading-relaxed text-muted-foreground">
              Your selected match rules contribute to each order’s review score. Orders scoring 70 or higher are flagged for review before fulfillment.
            </p>
            <p className="text-xs leading-relaxed text-muted-foreground">
              The score measures match strength—not the probability of fraud. Each flag shows which details matched, such as email, phone, shipping address, customer name, or SKU.
            </p>
          </div>
        </div>
      </CardContent>
    </Card>
  );
}

function OrderDetailsModal({ order, isOpen, onClose }: { order: Order; isOpen: boolean; onClose: () => void }) {
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const [showDismissDialog, setShowDismissDialog] = useState(false);
  const [isDismissing, setIsDismissing] = useState(false);

  useEffect(() => {
    if (!isOpen) return;
    // Activation milestone only: record whether this browser session reached
    // any match review. Do not transmit or persist an order identifier.
    void trackProductEvent(
      { eventName: "match_review_opened", properties: {} },
      "first-review"
    );
  }, [isOpen]);

  const dismissMutation = useMutation({
    mutationFn: async (orderId: string) => {
      const response = await apiRequest("POST", `/api/orders/${orderId}/dismiss`);
      return await response.json();
    },
    onSuccess: ({ tagRemoval }) => {
      // Invalidate queries to refresh the list
      queryClient.invalidateQueries({ queryKey: ['/api/orders/flagged'] });
      queryClient.invalidateQueries({ queryKey: ['/api/dashboard/stats'] });

      toast(tagRemoval === "unconfirmed" ? {
        title: "Order dismissed. Check the Shopify tag.",
        description: `Shopify did not confirm removal of Merge_Review_Candidate from order #${order.orderNumber}. Check the order in Shopify.`,
        variant: "destructive",
        duration: 15000,
      } : {
        title: "Order dismissed",
        description: `Order #${order.orderNumber} has been dismissed and removed from the flagged list.`,
      });

      setShowDismissDialog(false);
      onClose();
    },
    onError: (error: Error) => {
      toast({
        title: "Error dismissing order",
        description: error.message,
        variant: "destructive",
      });
      setIsDismissing(false);
    },
  });

  const handleDismiss = () => {
    setIsDismissing(true);
    dismissMutation.mutate(order.id);
  };

  return (
    <>
      <Dialog open={isOpen} onOpenChange={onClose}>
        <DialogContent
          className="!left-2 !right-2 !top-2 !bottom-[calc(6.5rem+env(safe-area-inset-bottom))] !w-auto !max-w-none !translate-x-0 !translate-y-0 overflow-y-auto rounded-lg p-4 sm:!left-[50%] sm:!right-auto sm:!top-[50%] sm:!bottom-auto sm:!w-full sm:!max-w-2xl sm:!translate-x-[-50%] sm:!translate-y-[-50%] sm:max-h-[90vh] sm:p-6"
          data-testid="dialog-order-details"
        >
          <DialogHeader>
            <DialogTitle className="text-xl">Order #{order.orderNumber} Details</DialogTitle>
            <DialogDescription>
              Review detailed information about this flagged order
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-6">
            <div>
              <h3 className="text-sm font-semibold mb-3 flex items-center gap-2">
                <AlertCircle className="h-4 w-4" />
                Duplicate Detection
              </h3>
              <div className="bg-muted/50 rounded-md p-4 space-y-2">
                <div className="flex items-center justify-between">
                  <span className="text-sm text-muted-foreground">Review Score</span>
                  {order.matchConfidence != null && <ReviewScoreBadge score={order.matchConfidence} />}
                </div>
                <div className="flex items-center justify-between">
                  <span className="text-sm text-muted-foreground">Match Evidence</span>
                  <span className="text-sm font-medium">{order.matchReason}</span>
                </div>
                <div className="flex items-center justify-between">
                  <span className="text-sm text-muted-foreground">Flagged Date</span>
                  <span className="text-sm font-medium">
                    {order.flaggedAt ? format(new Date(order.flaggedAt), 'MMM d, yyyy h:mm a') : '-'}
                  </span>
                </div>
              </div>
            </div>

            <div>
              <h3 className="text-sm font-semibold mb-3 flex items-center gap-2">
                <Package className="h-4 w-4" />
                Order Information
              </h3>
              <div className="bg-muted/50 rounded-md p-4 space-y-2">
                <div className="flex items-center justify-between">
                  <span className="text-sm text-muted-foreground">Order ID</span>
                  <span className="text-sm font-medium font-mono">{order.shopifyOrderId}</span>
                </div>
                <div className="flex items-center justify-between">
                  <span className="text-sm text-muted-foreground">Order Total</span>
                  <span className="text-sm font-medium">{order.currency} ${order.totalPrice}</span>
                </div>
                <div className="flex items-center justify-between">
                  <span className="text-sm text-muted-foreground flex items-center gap-1">
                    <Calendar className="h-3 w-3" />
                    Created
                  </span>
                  <span className="text-sm font-medium">
                    {format(new Date(order.createdAt), 'MMM d, yyyy h:mm a')}
                  </span>
                </div>
              </div>
            </div>

            <div>
              <h3 className="text-sm font-semibold mb-3">Customer Information</h3>
              <div className="bg-muted/50 rounded-md p-4 space-y-2">
                <div className="flex items-center gap-2">
                  <Avatar className="h-10 w-10">
                    <AvatarFallback className="bg-primary/10 text-primary">
                      {order.customerName?.charAt(0) || order.customerEmail?.charAt(0).toUpperCase() || '?'}
                    </AvatarFallback>
                  </Avatar>
                  <div className="overflow-hidden">
                    <div className="text-sm font-medium truncate">{order.customerName || 'Unknown Customer'}</div>
                    <div className="text-xs text-muted-foreground flex items-center gap-1 truncate">
                      <Mail className="h-3 w-3 shrink-0" />
                      {order.customerEmail || 'No Email'}
                    </div>
                  </div>
                </div>
                {order.customerPhone && (
                  <div className="flex items-center gap-1 text-sm text-muted-foreground pt-2">
                    <Phone className="h-3 w-3" />
                    {order.customerPhone}
                  </div>
                )}
              </div>
            </div>

            {order.shippingAddress && (
              <div>
                <h3 className="text-sm font-semibold mb-3 flex items-center gap-2">
                  <MapPin className="h-4 w-4" />
                  Shipping Address
                </h3>
                <div className="bg-muted/50 rounded-md p-4">
                  <div className="text-sm space-y-1">
                    {order.shippingAddress.address1 && <div>{order.shippingAddress.address1}</div>}
                    {order.shippingAddress.address2 && <div>{order.shippingAddress.address2}</div>}
                    <div>
                      {[
                        order.shippingAddress.city,
                        order.shippingAddress.province,
                        order.shippingAddress.zip
                      ].filter(Boolean).join(', ')}
                    </div>
                    {order.shippingAddress.country && <div>{order.shippingAddress.country}</div>}
                  </div>
                </div>
              </div>
            )}

            <div className="flex flex-col sm:flex-row gap-2 pt-4">
              <Button variant="outline" className="flex-1" onClick={onClose} data-testid="button-close-details">
                Close
              </Button>
              <Button
                variant="destructive"
                className="flex-1"
                onClick={() => setShowDismissDialog(true)}
                data-testid="button-dismiss-order"
              >
                <X className="h-4 w-4 mr-2" />
                Dismiss Order
              </Button>
              <Button variant="default" className="flex-1" asChild data-testid="button-view-in-shopify">
                <a
                  href={`https://${order.shopDomain || 'admin.shopify.com'}/admin/orders/${order.shopifyOrderId}`}
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  View in Shopify
                </a>
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      <AlertDialog open={showDismissDialog} onOpenChange={setShowDismissDialog}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Dismiss Order?</AlertDialogTitle>
            <AlertDialogDescription>
              This removes the order from the flagged list and keeps its history.{" "}
              {order.flagSource === "historical"
                ? "Shopify tags will not change."
                : "We’ll ask Shopify to remove only the Merge_Review_Candidate tag."}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={isDismissing}>Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={handleDismiss}
              disabled={isDismissing}
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
              data-testid="button-confirm-dismiss"
            >
              {isDismissing ? "Dismissing..." : "Dismiss Order"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}

function MobileOrderCard({ order, onClick }: { order: Order; onClick: () => void }) {
  return (
    <Card className="mb-3 active:scale-[0.99] transition-transform" onClick={onClick}>
      <CardContent className="p-4">
        <div className="flex justify-between items-start mb-3">
          <div>
            <div className="font-semibold text-sm">#{order.orderNumber}</div>
            <div className="text-xs text-muted-foreground">
              {order.flaggedAt ? format(new Date(order.flaggedAt), 'MMM d, h:mm a') : '-'}
            </div>
          </div>
          <div className="text-right">
            {order.matchConfidence != null && <ReviewScoreBadge score={order.matchConfidence} />}
          </div>
        </div>

        <div className="flex items-center gap-3 mb-3">
          <Avatar className="h-9 w-9">
            <AvatarFallback className="text-xs bg-primary/10 text-primary">
              {order.customerName?.charAt(0) || order.customerEmail?.charAt(0).toUpperCase() || '?'}
            </AvatarFallback>
          </Avatar>
          <div className="overflow-hidden">
            <div className="text-sm font-medium truncate">{order.customerName || 'Unknown'}</div>
            <div className="text-xs text-muted-foreground truncate">{order.customerEmail || 'No Email'}</div>
          </div>
        </div>

        <div className="flex items-center justify-between pt-2 border-t border-border/50">
          <div className="text-sm font-medium">
            {order.currency} ${order.totalPrice}
          </div>
          <Button variant="ghost" size="sm" className="h-8 px-2 text-xs text-primary hover:text-primary/80">
            View Details <ChevronRight className="h-3 w-3 ml-1" />
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}

function FlaggedOrdersPagination({
  total,
  limit,
  offset,
  onPrevious,
  onNext,
}: {
  total: number;
  limit: number;
  offset: number;
  onPrevious: () => void;
  onNext: () => void;
}) {
  const start = total === 0 ? 0 : offset + 1;
  const end = Math.min(offset + limit, total);
  const canPrevious = offset > 0;
  const canNext = offset + limit < total;

  if (total <= limit && offset === 0) {
    return null;
  }

  return (
    <div className="mt-4 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
      <p className="text-sm text-muted-foreground">
        Showing {start}-{end} of {total}
      </p>
      <div className="flex items-center gap-2">
        <Button
          type="button"
          variant="outline"
          size="icon"
          disabled={!canPrevious}
          onClick={onPrevious}
          aria-label="Previous page"
          data-testid="button-flagged-orders-previous"
        >
          <ChevronLeft className="h-4 w-4" />
        </Button>
        <Button
          type="button"
          variant="outline"
          size="icon"
          disabled={!canNext}
          onClick={onNext}
          aria-label="Next page"
          data-testid="button-flagged-orders-next"
        >
          <ChevronRight className="h-4 w-4" />
        </Button>
      </div>
    </div>
  );
}

function FlaggedOrdersTable({
  orders,
  total,
  limit,
  offset,
  onPreviousPage,
  onNextPage,
}: {
  orders: Order[];
  total: number;
  limit: number;
  offset: number;
  onPreviousPage: () => void;
  onNextPage: () => void;
}) {
  const [selectedOrder, setSelectedOrder] = useState<Order | null>(null);

  return (
    <>
      {/* Desktop Table View */}
      <Card className="hidden md:block">
        <CardHeader>
          <CardTitle className="text-lg font-semibold">Flagged Orders</CardTitle>
        </CardHeader>
        <CardContent className="p-0">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className="w-[140px]">Order Number</TableHead>
                <TableHead>Customer</TableHead>
                <TableHead>Match Evidence</TableHead>
                <TableHead className="text-right">Order Total</TableHead>
                <TableHead>Date Flagged</TableHead>
                <TableHead className="text-right">Actions</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {orders.map((order) => (
                <TableRow
                  key={order.id}
                  className="hover-elevate cursor-pointer"
                  onClick={() => setSelectedOrder(order)}
                  data-testid={`row-order-${order.id}`}
                >
                  <TableCell className="font-semibold" data-testid={`text-order-number-${order.id}`}>
                    #{order.orderNumber}
                  </TableCell>
                  <TableCell>
                    <div className="flex items-center gap-2">
                      <Avatar className="h-8 w-8">
                        <AvatarFallback className="text-xs bg-primary/10 text-primary">
                          {order.customerName?.charAt(0) || order.customerEmail?.charAt(0).toUpperCase() || '?'}
                        </AvatarFallback>
                      </Avatar>
                      <div>
                        <div className="text-sm font-medium" data-testid={`text-customer-name-${order.id}`}>
                          {order.customerName || 'Unknown'}
                        </div>
                        <div className="text-xs text-muted-foreground" data-testid={`text-customer-email-${order.id}`}>
                          {order.customerEmail || 'No Email'}
                        </div>
                      </div>
                    </div>
                  </TableCell>
                  <TableCell>
                    {order.matchConfidence != null && <ReviewScoreBadge score={order.matchConfidence} />}
                    <div className="text-xs text-muted-foreground mt-1" data-testid={`text-match-reason-${order.id}`}>
                      {order.matchReason}
                    </div>
                  </TableCell>
                  <TableCell className="text-right font-medium" data-testid={`text-order-total-${order.id}`}>
                    {order.currency} ${order.totalPrice}
                  </TableCell>
                  <TableCell className="text-sm text-muted-foreground" data-testid={`text-flagged-date-${order.id}`}>
                    {order.flaggedAt ? format(new Date(order.flaggedAt), 'MMM d, yyyy') : '-'}
                  </TableCell>
                  <TableCell className="text-right">
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={(e) => {
                        e.stopPropagation();
                        setSelectedOrder(order);
                      }}
                      data-testid={`button-view-details-${order.id}`}
                    >
                      View Details
                    </Button>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </CardContent>
      </Card>

      {/* Mobile List View */}
      <div className="md:hidden space-y-3">
        <h3 className="text-lg font-semibold mb-2 px-1">Flagged Orders</h3>
        {orders.map((order) => (
          <MobileOrderCard
            key={order.id}
            order={order}
            onClick={() => setSelectedOrder(order)}
          />
        ))}
      </div>

      <FlaggedOrdersPagination
        total={total}
        limit={limit}
        offset={offset}
        onPrevious={onPreviousPage}
        onNext={onNextPage}
      />

      {selectedOrder && (
        <OrderDetailsModal
          order={selectedOrder}
          isOpen={!!selectedOrder}
          onClose={() => setSelectedOrder(null)}
        />
      )}
    </>
  );
}

type FlaggedOrdersResponse = {
  orders: Order[];
  total: number;
  limit: number;
  offset: number;
};

export default function Dashboard() {
  const [flaggedOrdersPage, setFlaggedOrdersPage] = useState(0);
  const flaggedOrdersOffset = flaggedOrdersPage * FLAGGED_ORDERS_PAGE_SIZE;

  useEffect(() => {
    void trackProductEvent(
      { eventName: "dashboard_opened", properties: {} },
      "dashboard"
    );
  }, []);

  const { data: stats, isLoading: statsLoading } = useQuery<DashboardStats>({
    queryKey: ['/api/dashboard/stats'],
    refetchInterval: 30000,
  });

  const { data: onboardingStatus } = useQuery<OnboardingStatus>({
    queryKey: ["/api/onboarding/status"],
    refetchInterval: 30000,
  });

  const { data: flaggedOrdersData, isLoading: ordersLoading } = useQuery<FlaggedOrdersResponse>({
    queryKey: ['/api/orders/flagged', flaggedOrdersPage],
    queryFn: async () => {
      const response = await apiRequest(
        "GET",
        `/api/orders/flagged?limit=${FLAGGED_ORDERS_PAGE_SIZE}&offset=${flaggedOrdersOffset}`
      );
      return await response.json();
    },
    refetchInterval: 30000,
  });

  const orders = flaggedOrdersData?.orders ?? [];
  const totalFlaggedOrders = flaggedOrdersData?.total ?? 0;
  const currentLimit = flaggedOrdersData?.limit ?? FLAGGED_ORDERS_PAGE_SIZE;
  const currentOffset = flaggedOrdersData?.offset ?? flaggedOrdersOffset;

  useEffect(() => {
    if (
      flaggedOrdersData &&
      flaggedOrdersData.total > 0 &&
      flaggedOrdersData.orders.length === 0 &&
      flaggedOrdersPage > 0
    ) {
      setFlaggedOrdersPage((page) => Math.max(page - 1, 0));
    }
  }, [flaggedOrdersData, flaggedOrdersPage]);

  return (
    <div className="min-h-screen bg-background">
      <Header />

      <main className="container mx-auto px-4 pb-[calc(7rem+env(safe-area-inset-bottom))] pt-6 sm:px-6 md:pb-6">
        <OnboardingChecklist />
        <MonitoringActiveBanner status={onboardingStatus} stats={stats} />
        <QuotaWarningBanner />
        <ReviewPromptBanner />
        {statsLoading ? (
          <div className="mb-6 grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
            {[1, 2, 3, 4, 5].map((i) => (
              <Card key={i}>
                <CardContent className="p-6">
                  <Skeleton className="h-20 w-full" />
                </CardContent>
              </Card>
            ))}
          </div>
        ) : stats ? (
          <div className="mb-6 grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
            <StatsCard title="Open Flags" value={stats.totalFlagged} icon={AlertCircle} context="Needs review" />
            <StatsCard title="Orders Checked" value={onboardingStatus?.totalOrdersProcessed ?? "-"} icon={Package} context="In total" />
            <StatsCard title="Value of Flagged Orders" value={`$${stats.potentialDuplicateValue.toLocaleString()}`} icon={DollarSign} context="Open flags" />
            <StatsCard title="Flagged Today" value={stats.ordersFlaggedToday} icon={Flag} context="Since midnight" />
            <StatsCard title="Average Resolution Time" value={stats.averageResolutionTime > 0 ? `${stats.averageResolutionTime}h` : "—"} icon={Clock} context={stats.averageResolutionTime > 0 ? "All resolved flags" : "No resolved flags yet"} />
          </div>
        ) : null}
        <HistoricalScanCard openFlagCount={stats?.totalFlagged} />
        <DetectionGuide />
        <div id="flagged-orders" className="scroll-mt-24">
          {ordersLoading ? (
            <Card>
              <CardContent className="p-6">
                <Skeleton className="h-64 w-full" />
              </CardContent>
            </Card>
          ) : orders && orders.length > 0 ? (
            <FlaggedOrdersTable
              orders={orders}
              total={totalFlaggedOrders}
              limit={currentLimit}
              offset={currentOffset}
              onPreviousPage={() =>
                setFlaggedOrdersPage((page) => Math.max(page - 1, 0))
              }
              onNextPage={() => setFlaggedOrdersPage((page) => page + 1)}
            />
          ) : (
            <EmptyState ordersChecked={onboardingStatus?.totalOrdersProcessed} />
          )}
          </div>
      </main>
    </div>
  );
}
