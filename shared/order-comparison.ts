import type { Order } from "./schema";

// Only expose fields needed for the comparison, not the full address or item payload.
export function comparisonOrder(order: Order) {
  const a = order.shippingAddress;
  const skus = Array.isArray(order.lineItems)
    ? order.lineItems.map(item => item?.sku).filter((sku): sku is string => typeof sku === "string" && !!sku.trim())
    : [];
  return {
    orderNumber: order.orderNumber,
    shopifyOrderId: order.shopifyOrderId,
    createdAt: new Date(order.createdAt).toISOString(),
    total: `${order.currency} ${order.totalPrice}`,
    name: order.customerName === "Unknown" ? null : order.customerName,
    email: order.customerEmail,
    phone: order.customerPhone,
    address: a && [a.address1, a.address2, a.city, a.province, a.zip, a.country].filter(Boolean).join(", "),
    skus: Array.from(new Set(skus)),
  };
}

export type ComparisonOrder = ReturnType<typeof comparisonOrder>;
