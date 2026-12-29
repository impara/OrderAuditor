import express from "express";
import { afterEach, expect, it, vi } from "vitest";
import type { Order } from "@shared/schema";
import { detectionSettings, orders } from "@shared/schema";
import { registerRoutes } from "./routes";
import { processOrder } from "./services/order-processing.service";
import { storage } from "./storage";
import { db } from "./db";

// Exercise the real matching, processing, tag client, dismissal route and resolver.
// Only synthetic data: replace persistence, Shopify I/O, session and background services.
vi.mock("./db", () => ({ db: { select: vi.fn() }, pool: {} }));
vi.mock("./shopify-auth", () => ({
  auth: vi.fn(), authCallback: vi.fn(),
  verifyRequest: (_req: unknown, res: express.Response, next: express.NextFunction) => {
    res.locals.shopify = { shop: "test.myshopify.com", accessToken: "synthetic" };
    next();
  },
}));
vi.mock("./services/queue.service", () => ({ queueService: {} }));
vi.mock("./services/notification.service", () => ({ notificationService: {} }));
vi.mock("./services/subscription.service", () => ({ subscriptionService: {
  checkQuota: async () => ({ allowed: true }), recordOrder: async () => ({ orderLimit: -1 }),
} }));
vi.mock("./utils/logger", () => ({ logger: { info: vi.fn(), debug: vi.fn(), warn: vi.fn(), error: vi.fn() } }));

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

it.each(["confirmed", "unconfirmed", "historical"] as const)("flag to dismissal: %s", async scenario => {
  const shop = "test.myshopify.com";
  const rows: Order[] = [];
  const tags = new Set(["VIP", "warehouse-a"]);
  const marker = "Merge_Review_Candidate";
  const input = (id: string) => ({
    shopDomain: shop, shopifyOrderId: id, orderNumber: id, createdAt: new Date(),
    customerEmail: "order@example.invalid", customerName: "Test Customer",
    currency: "USD", totalPrice: "10.00", lineItems: [],
  });
  vi.mocked(db.select).mockImplementation(() => ({
    from: (table: unknown) => ({ where: () => {
      if (table === detectionSettings) return { limit: () => [{ timeWindowHours: 24, matchEmail: true }] };
      if (table === orders) return rows;
      throw new Error("Unexpected table");
    } }),
  }) as any);
  vi.spyOn(storage, "getOrderByShopifyId").mockImplementation(async (s, id) => rows.find(r => r.shopDomain === s && r.shopifyOrderId === id));
  vi.spyOn(storage, "getOrder").mockImplementation(async (s, id) => rows.find(r => r.shopDomain === s && r.id === id));
  vi.spyOn(storage, "createOrder").mockImplementation(async values => {
    const row = { ...values, id: `row-${values.shopifyOrderId}` } as Order;
    rows.push(row);
    return row;
  });
  vi.spyOn(storage, "updateOrder").mockImplementation(async (s, id, patch) => Object.assign(rows.find(r => r.shopDomain === s && r.id === id)!, patch));
  vi.spyOn(storage, "getSettings").mockResolvedValue(undefined);
  const audit = vi.spyOn(storage, "createAuditLog").mockResolvedValue({} as any);
  const http = globalThis.fetch;
  const provider = vi.fn(async (_url: string, init: RequestInit) => {
    const { query, variables } = JSON.parse(String(init.body));
    const op = query.includes("tagsRemove(") ? "tagsRemove" : "tagsAdd";
    if (op === "tagsRemove" && scenario === "unconfirmed") return new Response(null, {status: 503});
    for (const tag of variables.tags) op === "tagsAdd" ? tags.add(tag) : tags.delete(tag);
    return Response.json({ data: { [op]: { node: { id: variables.id }, userErrors: [] } } });
  });
  vi.stubGlobal("fetch", provider);
  const server = await registerRoutes(express());
  try {
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Expected loopback port");
    const dismiss = () => http(`http://127.0.0.1:${address.port}/api/orders/row-1077/dismiss`, {method: "POST"});
    const live = { mode: "live" } as const;
    const first = await processOrder(input("1076"), "synthetic", live);
    expect(first.order?.isFlagged).toBe(false);
    expect(provider).not.toHaveBeenCalled();
    const historical = scenario === "historical";
    // Historical flags never own a Shopify tag, even if a merchant added one.
    if (historical) tags.add(marker);
    const second = await processOrder(input("1077"), "synthetic", historical ? {mode: "historical", scanRunId: "scan"} : live);
    expect(second.order).toMatchObject({ isFlagged: true, duplicateOfOrderId: "row-1076", matchConfidence: 70 });
    const compare = () => http(`http://127.0.0.1:${address.port}/api/orders/row-1077/comparison?shop=other.myshopify.com&peer=ignored`);
    const response = await compare();
    expect(response.headers.get("cache-control")).toContain("no-store");
    expect(await response.json()).toEqual({
      orderNumber: "1076", shopifyOrderId: "1076", createdAt: first.order!.createdAt.toISOString(),
      name: "Test Customer", email: "order@example.invalid", total: "USD 10.00", skus: [],
    });
    rows[0].shopDomain = "other.myshopify.com";
    expect(await (await compare()).json()).toBeNull();
    rows[0].shopDomain = shop;
    rows[1].shopDomain = "other.myshopify.com";
    expect(await (await compare()).json()).toBeNull();
    rows[1].shopDomain = shop;
    expect([...tags]).toEqual(["VIP", "warehouse-a", marker]);
    tags.add("packed");
    const result = await dismiss();
    expect(result.status).toBe(200);
    const body = await result.json();
    expect(body).toMatchObject({ success: true, order: { isFlagged: false, resolvedBy: "manual_dashboard" } });
    expect(await (await compare()).json()).toBeNull();
    expect(audit).toHaveBeenCalledTimes(1);
    expect((await dismiss()).status).toBe(400);
    expect((await processOrder(input("1077"), "synthetic", live)).skippedReason).toBe("existing");
    expect(rows).toHaveLength(2);
    expect(audit).toHaveBeenCalledTimes(1);
    expect(provider).toHaveBeenCalledTimes(historical ? 0 : 2);
    for (const [url, init] of provider.mock.calls) {
      expect(url).toBe(`https://${shop}/admin/api/2026-07/graphql.json`);
      expect(JSON.parse(String(init.body)).variables).toEqual({id: "gid://shopify/Order/1077", tags: [marker]});
    }
    expect([...tags]).toEqual(scenario === "confirmed" ? ["VIP", "warehouse-a", "packed"] : ["VIP", "warehouse-a", marker, "packed"]);
    expect(body.tagRemoval, body.message).toBe(historical ? "not_applicable" : scenario);
    expect(audit.mock.calls[0][0].details).toMatchObject({ tagRemoval: body.tagRemoval });
    if (scenario === "unconfirmed") expect(body.message).toContain("did not confirm");
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
});
