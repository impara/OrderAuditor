import { AlertTriangle, CheckCircle2, Clock } from "lucide-react";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";

export interface OnboardingStatus {
  webhooksReceived: boolean;
  lastWebhookReceivedAt: string | null;
  lastOrderNumber: string | null;
  totalOrdersProcessed: number;
  detectionConfigured: boolean;
  detectionSettings: {
    matchEmail: boolean;
    matchPhone: boolean;
    matchAddress: boolean;
    matchSku: boolean;
    timeWindowHours: number;
  } | null;
  piiAccessLikelyBlocked: boolean;
  subscription: {
    quotaUsed: number;
    quotaLimit: number;
  };
}

export function newOrderRules(rules: NonNullable<OnboardingStatus["detectionSettings"]>) {
  return [
    rules.matchEmail && "email",
    rules.matchPhone && "phone",
    rules.matchAddress && "shipping address",
    rules.matchSku && "SKU",
  ].filter(Boolean).join(", ");
}

export function OnboardingChecklist({ status }: { status: OnboardingStatus }) {
  const rules = status.detectionSettings;
  // New stores get default rules on first use. Missing settings are not disabled settings.
  const disabled = rules !== null && !status.detectionConfigured;
  const missingEmail = status.piiAccessLikelyBlocked && (!rules || rules.matchEmail);
  const { quotaLimit, quotaUsed } = status.subscription;
  const paused = quotaLimit !== -1 && quotaUsed >= quotaLimit;
  const needsAttention = disabled || missingEmail || paused;
  const Icon = needsAttention ? AlertTriangle : status.webhooksReceived ? CheckCircle2 : Clock;
  const search = window.location.search;
  const supportParams = new URLSearchParams(search);
  supportParams.set("source", "customer_data_access");

  return (
    <Card className={needsAttention ? "mb-4 border-amber-500/50" : "mb-4"}>
      <CardContent className="flex flex-col gap-3 p-4 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex items-start gap-3">
          <Icon aria-hidden className={`mt-0.5 h-5 w-5 shrink-0 ${needsAttention ? "text-amber-600" : "text-muted-foreground"}`} />
          <div className="space-y-1 text-sm text-muted-foreground">
            <h2 className="font-semibold text-foreground">
              {disabled ? "Matching is off for new orders" : paused ? "New order checks are paused" : "New order checks"}
            </h2>
            {disabled ? (
              <p>Turn on at least one matching rule to check new orders.</p>
            ) : rules ? (
              <p>Matching rules: {newOrderRules(rules)}. Time window: {rules.timeWindowHours} {rules.timeWindowHours === 1 ? "hour" : "hours"}.</p>
            ) : (
              <p>Default rules apply unless you choose different ones.</p>
            )}
            {!paused && !disabled && (status.webhooksReceived ? (
              <p>Shopify has sent a new order. Open flags appear here.</p>
            ) : (
              <p>Waiting for the first new order from Shopify. No test order needed.</p>
            ))}
            <details className="text-xs">
              <summary className="cursor-pointer font-medium text-foreground">Order activity and plan limit</summary>
              {status.lastOrderNumber && <p>Latest order on file: #{status.lastOrderNumber}</p>}
              {status.lastWebhookReceivedAt ? (
                <p>Last new order update: {new Date(status.lastWebhookReceivedAt).toLocaleString()}</p>
              ) : (
                <p>If an order placed after installation is missing, check Webhook Status in Settings under Notifications.</p>
              )}
              <p>{quotaLimit === -1 ? "Unlimited flags" : `${quotaUsed} of ${quotaLimit} flags used this cycle`}</p>
            </details>
            {missingEmail && (
              <p>
                No email addresses were available on the orders checked. If you collect emails,{" "}
                <a className="underline" data-testid="button-fix-pii-access" href={`/support?${supportParams}`}>contact support</a>.
              </p>
            )}
          </div>
        </div>
        <Button size="sm" variant={disabled ? "default" : "outline"} asChild
          data-testid={disabled ? "button-configure-detection" : "button-adjust-settings"}>
          <a href={`/settings${search}`}>{disabled ? "Choose matching rules" : "Review matching rules"}</a>
        </Button>
      </CardContent>
    </Card>
  );
}
