# Test Scripts

## Local integration first

Run `npm run test:local` from the app root with the `.nvmrc` Node version and installed app dependencies. Requires a non-root Unix user, PostgreSQL `initdb` and `postgres` on PATH (or `PG_BINDIR`), `playwright-core` (or its absolute directory in `PLAYWRIGHT_CORE`), sandboxed Chromium (`CHROME_BIN` if needed), writable private scratch space and free loopback port 4173. No Shopify credentials or existing database required.

This test creates a private socket-only PostgreSQL cluster using the current Drizzle schema, starts the actual webhook worker, Express routes and Vite, and drives the dashboard via Chromium. The shop identity, signed orders and Shopify API responses are synthetic. The test removes its own cluster and closes the browser and listener. It does not exercise upgrade migrations, merchant authentication, real webhook delivery or Shopify writes. The scripts below that contact Shopify are separate live operations, not prerequisites for this test.

## Create Test Order

Script to quickly create test orders in Shopify for testing duplicate detection.

### Prerequisites

- `.env` file configured with `SHOPIFY_SHOP_DOMAIN` and `SHOPIFY_ACCESS_TOKEN`
- At least one product in your Shopify store (or the script will attempt to create an order without a product)

### Usage

#### Basic Usage

Create a test order with random customer data:

```bash
npm run test:order
# or
node scripts/create-test-order.js
```

#### Create Order with Specific Customer Data

```bash
node scripts/create-test-order.js \
  --email customer@example.com \
  --name "John Doe" \
  --phone "+1234567890" \
  --address "123 Main St" \
  --city "New York" \
  --zip "10001"
```

#### Create a Duplicate Order

To test duplicate detection, create a second order with the same customer email:

```bash
# First order
node scripts/create-test-order.js --email test@example.com --name "Test Customer"

# Second order (duplicate) - same email
node scripts/create-test-order.js --email test@example.com --name "Test Customer"
```

Or use the convenience script:

```bash
npm run test:duplicate
```

### Command Line Options

- `--email <email>` - Customer email address (default: random test email)
- `--name <name>` - Full customer name (default: "Test Customer")
- `--first <first>` - First name (default: extracted from --name)
- `--last <last>` - Last name (default: extracted from --name)
- `--phone <phone>` - Phone number (default: random US phone)
- `--address <address>` - Street address (default: random address)
- `--city <city>` - City (default: "Test City")
- `--province <province>` - State/Province (default: "CA")
- `--zip <zip>` - ZIP/Postal code (default: random)
- `--country <country>` - Country (default: "United States")
- `--duplicate` - Flag to indicate this is a duplicate test order

### Examples

**Create two orders from the same customer (duplicate test):**

```bash
# Order 1
node scripts/create-test-order.js \
  --email john@example.com \
  --name "John Smith" \
  --address "123 Oak St" \
  --city "San Francisco" \
  --zip "94102"

# Order 2 (duplicate - same email, same address)
node scripts/create-test-order.js \
  --email john@example.com \
  --name "John Smith" \
  --address "123 Oak St" \
  --city "San Francisco" \
  --zip "94102"
```

**Create order with different customer:**

```bash
node scripts/create-test-order.js \
  --email jane@example.com \
  --name "Jane Doe" \
  --address "456 Pine Ave" \
  --city "Los Angeles" \
  --zip "90001"
```

### Notes

- Orders are created with `financial_status: "pending"` so no payment is processed
- Receipt emails are disabled (`send_receipt: false`)
- The script will try to use an existing product from your store
- If no products exist, it will attempt to create an order with a test product (may fail if products are required)
- Each order includes a note: "Test order created by script"

### Troubleshooting

**Error: "Failed to create order"**

- Check that `SHOPIFY_SHOP_DOMAIN` and `SHOPIFY_ACCESS_TOKEN` are set correctly
- Verify your Shopify app has `write_orders` permission
- Ensure you have at least one product in your store

**Orders not showing in dashboard**

- Check webhook is registered: `curl https://your-domain.com/api/webhooks/status`
- Check application logs: `docker-compose logs -f app`
- Verify the webhook endpoint is receiving events

## Billing & Subscription Testing

### Test Billing System (`test-billing.ts`)

Comprehensive test suite for billing and subscription functionality:

```bash
# Run all billing tests
npm run test:billing

# Or directly with tsx
tsx scripts/test-billing.ts [shop-domain]

# With custom shop domain
tsx scripts/test-billing.ts my-test-shop.myshopify.com
```

**What it tests:**

1. ✅ Free tier initialization (auto-creates subscription with 50 duplicate flag limit)
2. ✅ Quota limits (within limit, at limit, over limit)
3. ✅ Subscription upgrade (free → paid, unlimited duplicate flags)
4. ✅ Subscription downgrade (paid → free, back to 50 limit)
5. ✅ Billing service (charge listing)
6. ✅ Limit hit scenario (end-to-end: 49 → 50 → upgrade → unlimited)

**Requirements:**

- Database connection configured
- Test shop domain (defaults to `test-shop.myshopify.com`)

**Example output:**

```
╔════════════════════════════════════════════════════════════╗
║     Billing & Subscription Test Suite                    ║
╚════════════════════════════════════════════════════════════╝

Test Shop: test-shop.myshopify.com

============================================================
1. Free Tier Initialization
============================================================

✅ Auto-initialize free tier
   Tier: free, Limit: 50, Count: 0
✅ Quota check on fresh subscription
   Allowed: true, Count: 0/50
...
```

### Test Billing Webhooks (`test-billing-webhook.sh`)

Test the `app_subscriptions/update` webhook with different subscription statuses:

```bash
# Test billing webhooks
./test-billing-webhook.sh [ngrok-url] [webhook-secret]

# Example
./test-billing-webhook.sh http://localhost:5000
```

**Tests:**

- `CANCELLED` - Subscription cancelled (downgrades to free tier)
- `ACTIVE` - Subscription active (upgrades to paid tier)
- `FROZEN` - Subscription frozen (downgrades to free tier)
- `DECLINED` - Subscription declined (downgrades to free tier)

**Test payloads:**

- `test-payloads/app-subscription-update.json` (CANCELLED)
- `test-payloads/app-subscription-update-active.json` (ACTIVE)
- `test-payloads/app-subscription-update-frozen.json` (FROZEN)
- `test-payloads/app-subscription-update-declined.json` (DECLINED)
