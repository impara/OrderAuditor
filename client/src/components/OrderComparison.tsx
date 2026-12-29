import { useState } from "react";
import { format } from "date-fns";
import { ExternalLink } from "lucide-react";
import type { ComparisonOrder } from "@shared/order-comparison";
import { Button } from "@/components/ui/button";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";

function OrderHeading({ order, shop, flagged }: { order: ComparisonOrder; shop?: string; flagged: boolean }) {
  const number = `#${order.orderNumber.replace(/^#/, "")}`;
  const canLink = shop && /^[a-z0-9][a-z0-9-]*\.myshopify\.com$/i.test(shop) && /^[1-9]\d*$/.test(order.shopifyOrderId);
  return (
    <th scope="col" className="p-2 text-left align-top">
      <span className="block text-xs font-normal text-muted-foreground">{flagged ? "Flagged" : "Matched with"}</span>
      {canLink ? (
        <a className="inline-block py-1 text-primary underline underline-offset-2" href={`https://${shop}/admin/orders/${order.shopifyOrderId}`}
          target="_blank" rel="noopener noreferrer" data-testid={flagged ? "button-view-in-shopify" : "link-matched-order"}>
          {number} in Shopify <ExternalLink aria-hidden="true" className="inline h-3 w-3" />
        </a>
      ) : number}
      <span className="block text-xs font-normal">{format(new Date(order.createdAt), "MMM d, yyyy · HH:mm")}</span>
    </th>
  );
}

export function OrderComparison({ order, peer, shop }: { order: ComparisonOrder; peer?: ComparisonOrder | null; shop?: string }) {
  const minutes = peer ? Math.floor(Math.abs(Date.parse(order.createdAt) - Date.parse(peer.createdAt)) / 60000) : 0;
  const otherSkus = new Set(peer?.skus);
  const common = order.skus.filter(sku => otherSkus.has(sku));
  const fields = [
    ["Customer", order.name, peer?.name],
    ["Email", order.email, peer?.email],
    ["Phone", order.phone, peer?.phone],
    ["Shipping address", order.address, peer?.address],
    ["Order total", order.total, peer?.total],
  ];
  return (
    <div className="min-w-0 overflow-hidden rounded-lg border text-sm [overflow-wrap:anywhere]">
      {peer && (
        <div className="space-y-1 bg-primary/5 p-3">
          <p className="font-semibold">{minutes === 0 ? "Less than a minute" : minutes === 1 ? "1 minute" : `${minutes} minutes`} apart</p>
          <p>{common.length ? <>Shared SKU{common.length > 1 ? "s" : ""}: <strong>{common.join(", ")}</strong></> :
            !order.skus.length || !peer.skus.length ? "SKU data missing for one or both orders." : "No shared SKUs."}</p>
        </div>
      )}
      <table className="w-full table-fixed text-left" aria-label="Saved order details">
        <thead><tr>
          <OrderHeading order={order} shop={shop} flagged />
          {peer && <OrderHeading order={peer} shop={shop} flagged={false} />}
        </tr></thead>
        {fields.map(([label, left, right]) => (left || right) && (
          <tbody key={label} className="border-t">
            <tr><th scope="rowgroup" colSpan={peer ? 2 : 1} className="px-2 pt-1.5 text-xs font-medium text-muted-foreground">
              {label}{peer && left && right && (left === right ? " · Same" : " · Different")}
            </th></tr>
            <tr className="align-top"><td className="px-2 pb-2">{left || "Not provided"}</td>
              {peer && <td className="px-2 pb-2">{right || "Not provided"}</td>}
            </tr>
          </tbody>
        ))}
      </table>
      {shop && <details className="border-t p-2 text-xs text-muted-foreground">
        <summary className="cursor-pointer">Shopify order IDs</summary>
        <p>Flagged: {order.shopifyOrderId}</p>{peer && <p>Matched with: {peer.shopifyOrderId}</p>}
      </details>}
    </div>
  );
}

const sample = {
  name: "Alex Lee", email: "alex@example.invalid", phone: null, skus: ["TEA-01"], total: "USD 19.00",
  shopifyOrderId: "", orderNumber: "1041", createdAt: "2026-05-12T10:00:00", address: "12 Maple St, Apt 2A",
};

// Separate from the real review dialog: no shop, requests, telemetry or dismissal mutation.
export function ExampleReview() {
  const [answer, setAnswer] = useState("");
  return (
    <Dialog onOpenChange={() => setAnswer("")}>
      <DialogTrigger asChild><Button variant="outline" size="sm" className="mt-3">Try an example</Button></DialogTrigger>
      <DialogContent className="max-h-[85dvh] w-[calc(100%-1rem)] gap-3 overflow-y-auto rounded-lg p-4 sm:max-w-xl">
        <DialogHeader className="pr-6 text-left">
          <DialogTitle>Example · Compare two orders</DialogTitle>
          <DialogDescription>These orders are fictional. Nothing will change in your store or count toward your limit.</DialogDescription>
        </DialogHeader>
        <p className="text-sm">With email and SKU matching on, the same email and item triggered this flag. Notice the different apartment numbers.</p>
        <OrderComparison peer={sample} order={{ ...sample, orderNumber: "1042", createdAt: "2026-05-12T10:17:00", address: "12 Maple St, Apt 2B" }} />
        <fieldset className="min-w-0 space-y-2">
          <legend className="text-sm font-semibold">What did the buyer say?</legend>
          <div className="flex flex-wrap gap-2">
            <Button size="sm" variant="outline" aria-pressed={answer === "both"} onClick={() => setAnswer("both")}>They want both</Button>
            <Button size="sm" variant="outline" aria-pressed={answer === "unsure"} onClick={() => setAnswer("unsure")}>No reply yet</Button>
          </div>
          <p role="status" className="text-sm">{answer === "both" ? "Choose Dismiss flag when both orders are intentional. That clears the flag without cancelling either order." :
            answer === "unsure" ? "Keep the flag and check with the buyer. A flag doesn’t stop shipping. Arrange a hold separately if needed." : ""}</p>
        </fieldset>
        <DialogClose asChild><Button>Finish example</Button></DialogClose>
      </DialogContent>
    </Dialog>
  );
}
