// Real app, queue and disposable PostgreSQL. Only Shopify is simulated.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { createHmac, randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_CORE || 'playwright-core');
const bin = name => process.env.PG_BINDIR ? join(process.env.PG_BINDIR, name) : name;
const shop = 'test-shop.myshopify.com'; // built-in development identity
const marker = 'Merge_Review_Candidate';
const tags = new Set(['VIP', 'warehouse-a']);
const operations = [], failures = [];
let history;
let historyGate;
const localFetch = globalThis.fetch;
const secret = randomBytes(32).toString('hex');
const chrome = process.env.CHROME_BIN || chromium.executablePath();
assert(existsSync(chrome), 'Chromium required');
for (const key of Object.keys(process.env)) {
  if (!['HOME', 'PATH', 'TMPDIR', 'LANG', 'PG_BINDIR'].includes(key)) delete process.env[key];
}
const root = mkdtempSync(join(tmpdir(), 'dg-'));
const data = join(root, 'pg');
let postgres, pool, queue, browser, server, vite;
// Let the bounded, synthetic run unwind rather than orphaning its cluster.
for (const signal of ['SIGINT','SIGTERM']) process.on(signal, () => { process.exitCode = 1; });

// No pass-through to the network. Refuse unplanned provider requests even
// when the caller normally catches the error and degrades to a free plan.
globalThis.fetch = async (url, init) => {
  try {
    if (init.method === 'GET' && history) {
      const request = new URL(url);
      if (request.href === `https://${shop}/admin/api/2025-10/webhooks.json`) {
        return Response.json({webhooks:[]});
      }
      assert.equal(request.origin + request.pathname, `https://${shop}/admin/api/2025-10/orders.json`);
      const from = Date.parse(request.searchParams.get('created_at_min'));
      const to = Date.parse(request.searchParams.get('created_at_max'));
      assert.equal(to - from, 60 * 86400000);
      // Hold the first synthetic response until the browser has observed the running state.
      if (historyGate) await historyGate.promise;
      return Response.json({orders: history});
    }
    assert.equal(init.method, 'POST');
    const { query, variables } = JSON.parse(init.body);
    if (query.includes('query ShopPlanEntitlement')) {
      assert.equal(url, `https://${shop}/admin/api/2025-10/graphql.json`);
      return Response.json({data:{shop:{plan:{partnerDevelopment:false}}}});
    }
    assert.equal(url, `https://${shop}/admin/api/2026-07/graphql.json`);
    const op = query.match(/\b(tagsAdd|tagsRemove)\(/)?.[1];
    assert(op);
    assert.deepEqual(variables, {id:'gid://shopify/Order/1077', tags:[marker]});
    operations.push(op);
    if (op === 'tagsAdd') tags.add(marker);
    else tags.delete(marker);
    return Response.json({data:{[op]:{node:{id:variables.id}, userErrors:[]}}});
  } catch (error) {
    failures.push('Unexpected provider request');
    throw error;
  }
};

async function until(check, label) {
  const end = Date.now() + 15000;
  do {
    if (await check()) return;
    await sleep(100);
  } while (Date.now() < end);
  throw Error(`Timed out: ${label}`);
}

async function run() {
  execFileSync(bin('initdb'), ['-D',data,'-U','dg','--auth-local=trust','--auth-host=reject','--locale=C','--encoding=UTF8'], {timeout:20000});
  postgres = spawn(bin('postgres'), ['-D',data,'-h','','-k',root,'-c','log_min_messages=warning'], {stdio:['ignore','ignore','inherit']});
  await once(postgres,'spawn');
  await until(() => {
    assert.equal(postgres.exitCode, null, 'PostgreSQL exited');
    return existsSync(join(root,'.s.PGSQL.5432'));
  }, 'private PostgreSQL socket');
  Object.assign(process.env, {
    NODE_ENV:'development', LOG_LEVEL:'error', APP_URL:'http://127.0.0.1:4173',
    DATABASE_URL:`postgresql://dg@localhost/postgres?host=${encodeURIComponent(root)}`,
    SHOPIFY_API_KEY:'synthetic-local', SHOPIFY_API_SECRET:secret,
  });
  const database = await import('../server/db.ts');
  pool = database.pool;
  const rows = async (sql, params) => (await pool.query(sql, params)).rows;
  await until(async () => {
    try { await rows('select 1'); return true; } catch (e) { if (e.code !== '57P03') throw e; }
  }, 'PostgreSQL readiness');
  assert.deepEqual(await rows('show data_directory'), [{data_directory:data}]);
  assert.deepEqual(await rows('show listen_addresses'), [{listen_addresses:''}]);
  const { pushSchema } = await import('drizzle-kit/api');
  const plan = await pushSchema(await import('../shared/schema.ts'), database.db);
  assert.equal(plan.hasDataLoss, false);
  await plan.apply(); // The repository's first migration assumes an existing schema.
  await rows('insert into shopify_sessions (id,shop,state,access_token) values ($1,$2,$3,$4)', [`offline_${shop}`,shop,'local','synthetic']);
  const {app} = await import('../server/app.ts');
  const {registerRoutes} = await import('../server/routes.ts');
  queue = (await import('../server/services/queue.service.ts')).queueService;
  await queue.initialize();
  await (await import('../server/workers/webhook-worker.ts')).webhookWorker.start();
  await (await import('../server/workers/historical-scan-worker.ts')).historicalScanWorker.start();
  server = await registerRoutes(app);
  const {createServer} = await import('vite');
  vite = await createServer({envFile:false, server:{middlewareMode:true,hmr:false},
    plugins:[{name:'synthetic-html',transformIndexHtml:html => html.replace('__APP_URL__','').replace(/^.*https:\/\/[^\n]+$/gm,'')}]});
  app.use(vite.middlewares);
  server.listen(4173,'127.0.0.1');
  await once(server,'listening');
  const base = process.env.APP_URL;
  const ready = await localFetch(base+'/api/ready');
  assert.equal((await ready.json()).status,'ready');
  console.log('PASS private PostgreSQL, Drizzle schema, pg-boss and worker ready');

  // Race the same two initializers used by the dashboard and first scan.
  const {storage} = await import('../server/storage.ts');
  const otherShop = 'parallel-init.example.invalid';
  const initialized = await Promise.all(Array.from({length:6}, () => Promise.all([
    storage.initializeSubscription(otherShop), storage.initializeSettings(otherShop)
  ])));
  const [[planRow, rulesRow]] = initialized;
  assert(initialized.every(([plan, rules]) => plan.id === planRow.id && rules.id === rulesRow.id));
  assert.equal(planRow.orderLimit,50);
  await rows("update subscriptions set tier='paid',order_limit=-1,monthly_order_count=7 where shopify_shop_domain=$1",[otherShop]);
  await rows('update detection_settings set match_phone=true where shop_domain=$1',[otherShop]);
  const existing = await storage.initializeSubscription(otherShop);
  assert.deepEqual([existing.id,existing.tier,existing.orderLimit,existing.monthlyOrderCount],[planRow.id,'paid',-1,7]);
  assert.equal((await storage.initializeSettings(otherShop)).matchPhone,true);
  await rows('delete from subscriptions where shopify_shop_domain=$1',[otherShop]);
  await rows('delete from detection_settings where shop_domain=$1',[otherShop]);
  console.log('PASS concurrent first-use initialization and preservation of existing plan, usage and rules');

  async function deliver(id, valid=true) {
    const body = JSON.stringify({id,order_number:id,created_at:new Date().toISOString(),email:'local@example.invalid',
      customer:{first_name:'Test',last_name:'Customer'},total_price:'10.00',currency:'USD',line_items:[]});
    const signature = createHmac('sha256',secret).update(valid ? body : 'different body').digest('base64');
    const res = await localFetch(base+'/api/webhooks/shopify/orders/create',{method:'POST',redirect:'error',body,
      headers:{'Content-Type':'application/json','X-Shopify-Topic':'orders/create','X-Shopify-Shop-Domain':shop,
        'X-Shopify-Delivery-Id':`fixture-${id}`,'X-Shopify-Hmac-Sha256':signature}});
    assert.equal(res.status,valid ? 200 : 401);
    if (!valid) return;
    const {jobId} = await res.json();
    assert(jobId);
    await until(async () => {
      const [job] = await rows('select state from pgboss.job where id=$1',[jobId]);
      assert(['active','created','completed'].includes(job?.state), `Unexpected job state: ${job?.state}`);
      return job.state==='completed';
    }, `worker ${id}`);
  }
  browser = await chromium.launch({executablePath:chrome,chromiumSandbox:true,handleSIGINT:false,handleSIGTERM:false});
  async function newPage() {
    const page = await browser.newPage({serviceWorkers:'block'});
    page.setDefaultTimeout(12000);
    // Vite transforms the app on navigation. Keep UI action timeouts independent.
    page.setDefaultNavigationTimeout(60000);
    await page.route('**/*',r=>new URL(r.request().url()).origin===base ? r.continue() : r.abort());
    page.on('pageerror',e=>failures.push(e.message.slice(0,100)));
    page.on('response',r=>{if(r.status()>=400) failures.push(`${r.status()} ${new URL(r.url()).pathname}`);});
    return page;
  }
  const {historicalScanService} = await import('../server/services/historical-scan.service.ts');
  async function checkPair(dialog, flagged, peer) {
    await dialog.getByTestId('link-matched-order').waitFor();
    assert.deepEqual(await dialog.locator('a[href*="/admin/orders/"]').evaluateAll(links=>links.map(a=>a.href)),
      [flagged,peer].map(id=>`https://${shop}/admin/orders/${id}`));
    assert.match(await dialog.innerText(),new RegExp(`#${peer} in Shopify`));
    assert.equal(await dialog.getByTestId('button-dismiss-order').innerText(),'Dismiss flag');
  }
  const layout = async page => {
    for (const width of [1280,390]) {
      await page.setViewportSize({width,height:844});
      assert(await page.evaluate(()=>document.documentElement.scrollWidth===innerWidth),`overflow at ${width}`);
    }
  };
  await rows(`insert into webhook_deliveries (shop_domain,delivery_id,topic,status) values
    ($1,'other-topic','orders/updated','processed'),($1,'failed-create','orders/create','failed')`,[shop]);
  for (const bucket of ['matches_found','no_matches','no_orders']) {
    historyGate = bucket === 'matches_found' ? Promise.withResolvers() : null;
    history = bucket === 'no_orders' ? [] : [1041,1042].map((id,i)=>({
      id,order_number:id,created_at:new Date(Date.now()-(10-i)*60000).toISOString(),
      email:`sample${bucket==='matches_found'?1:id}@example.invalid`,
      customer:{first_name:i?'Taylor':'Alex',last_name:'Sample'},total_price:'19.00',currency:'USD',
      line_items:[{title:'Sample',sku:'TEST-SKU',quantity:1,price:'19.00'}]
    }));
    const p = await newPage();
    if (bucket==='no_orders') {
      await rows("insert into historical_scan_runs (shop_domain,status) values ($1,'failed')",[shop]);
      await p.route('**/api/historical-scan/latest', r=>r.abort(), {times:1});
      await p.route('**/api/orders/flagged?*', r=>r.abort(), {times:1});
    }
    await p.goto(base);
    const start=p.getByRole('button',{name:'Start recent-order scan'});
    await p.getByText('Waiting for the first new order',{exact:false}).waitFor();
    await p.getByTestId('card-stat-open-flags').waitFor();
    assert.doesNotMatch(await p.locator('main').innerText(),/Action Required|reinstall|accessible|Matching is off/i);
    if (bucket==='no_orders') {
      await p.getByText('Scan status unavailable').waitFor();
      await p.getByText('Reload flags').waitFor();
      assert.equal(await start.count(),0);
      assert.equal(await p.getByText('No open flags right now').count(),0);
      await p.getByText('Reload flags').click();
      await p.getByText('Check again',{exact:true}).click();
      await p.getByText('Retry scan',{exact:true}).waitFor();
    } else await start.waitFor();
    await layout(p);
    assert(await p.getByTestId('scan-card').evaluate(el=>el.getBoundingClientRect().bottom < innerHeight));
    const t=Date.now();
    if (bucket==='no_matches') {
      // Simulate the install callback racing the first dashboard request.
      await historicalScanService.startOrRetry(shop);
    } else if (bucket==='no_orders') {
      await p.route('**/api/historical-scan', r=>r.abort(), {times:1});
      await p.getByText('Retry scan',{exact:true}).click();
      await p.getByText('The scan didn’t start.',{exact:false}).waitFor();
      await p.getByText('Retry scan',{exact:true}).click();
    } else {
      await start.click();
      await p.getByText('This page updates automatically',{exact:false}).waitFor();
      assert.equal(await p.getByText('No duplicate-looking orders found').count(),0);
      await p.getByText('Checking the last 60 days of orders…').waitFor();
      historyGate.resolve();
    }
    await p.getByText('60-day order scan complete').waitFor();
    const elapsed=Date.now()-t;
    await until(async()=> (await rows("select properties from product_events where event_name='scan_summary_viewed' and shop_domain=$1",[shop])).some(e=>e.properties.statusBucket===bucket),bucket);
    const [scan]=await rows('select status,orders_fetched,matches_found from historical_scan_runs where shop_domain=$1',[shop]);
    assert.deepEqual(scan,{status:'completed',orders_fetched:history.length,matches_found:bucket==='matches_found'?1:0});
    assert.deepEqual(operations,[]);
    await layout(p);
    await p.getByText('Order activity and plan limit').click();
    await p.getByText('0 of 50 flags used this cycle').waitFor();
    await p.getByText('Order activity and plan limit').click();
    const review = p.getByTestId('button-review-flagged-orders');
    if (bucket==='matches_found') {
      await review.waitFor();
      assert.equal(await p.getByText('Try an example').count(),0);
      assert(await review.evaluate(el=>el.getBoundingClientRect().bottom < innerHeight));
      assert.match(await review.innerText(),/#1042/);
      await review.click();
      const dialog=p.getByTestId('dialog-order-details');
      await dialog.waitFor();
      await checkPair(dialog,1042,1041);
      assert.match(await dialog.innerText(),/Shared SKU: TEST-SKU/);
      assert.match(await dialog.innerText(),/1 minute apart/);
      assert.match(await dialog.innerText(),/Customer · Different/);
      assert.match(await dialog.innerText(),/Email · Same/);
      assert.match(await dialog.innerText(),/Same email, Same SKU purchased/);
      await dialog.getByText('SKU contributed to this match but is off for new orders.',{exact:false}).waitFor();
      assert.match(await dialog.innerText(),/Selected rules for new orders: email, shipping address\./);
      await layout(p);
      const widths = await dialog.evaluate(async el => {
        await document.fonts.ready;
        await Promise.all(el.getAnimations().map(animation => animation.finished));
        return [el.scrollWidth, el.clientWidth];
      });
      assert.equal(widths[0], widths[1], `Mobile dialog scroll/client widths: ${widths}`);
      await dialog.getByRole('link',{name:'Review matching rules'}).click();
      const sku=p.getByTestId('switch-match-sku');
      await sku.waitFor();
      assert.equal(await sku.getAttribute('aria-checked'),'false');
      await sku.click();
      await p.getByTestId('button-save-settings').click();
      await p.getByText('Settings saved',{exact:true}).first().waitFor();
      await p.goto(base);
      await p.getByText('Matching rules: email, shipping address, SKU',{exact:false}).waitFor();
      await review.click();
      await dialog.waitFor();
      assert.match(await dialog.innerText(),/Selected rules for new orders: email, shipping address, SKU\./);
      assert.doesNotMatch(await dialog.innerText(),/off for new orders/);
      await p.getByTestId('button-dismiss-order').click();
      await p.getByText('Shopify tags will not change.',{exact:false}).waitFor();
      await p.getByTestId('button-confirm-dismiss').click();
      await p.getByText('1 group of similar orders found',{exact:false}).waitFor();
      await p.getByText('No open flags right now').waitFor();
      assert.equal(await review.count(),0);
      await p.reload();
      await p.getByText('1 group of similar orders found',{exact:false}).waitFor();
      assert.deepEqual(await rows("select event_name from product_events where event_name != 'dashboard_opened' order by occurred_at"),
        [{event_name:'scan_summary_viewed'},{event_name:'match_review_opened'}]);
    } else {
      await p.getByText(bucket==='no_orders'?'No orders were available':'2 orders checked · none flagged.',{exact:false}).waitFor();
      assert.equal(await review.count(),0);
      const demoState=()=>rows(`select (select count(*) from orders) as orders,
        (select count(*) from audit_logs) as audits, (select monthly_order_count from subscriptions) as flags,
        (select count(*) from product_events where event_name='match_review_opened') as reviews`);
      const original=await demoState();
      assert.equal(original[0].reviews,'0');
      const requests=[];
      const watch=r=>{if(r.method()!=='GET'||r.url().endsWith('/comparison'))requests.push(new URL(r.url()).pathname);};
      p.on('request',watch);
      const example=p.getByRole('button',{name:'Try an example'});
      await example.click();
      const demo=p.getByRole('dialog',{name:/Example/});
      await demo.waitFor();
      assert.match(await demo.innerText(),/17 minutes apart/);
      assert.match(await demo.innerText(),/Shipping address · Different/);
      assert.equal(await demo.locator('a').count(),0);
      await demo.getByRole('button',{name:'No reply yet'}).click();
      await demo.getByText('Keep the flag',{exact:false}).waitFor();
      assert(await demo.evaluate(e=>e.scrollWidth===e.clientWidth));
      await demo.getByRole('button',{name:'They want both'}).click();
      await demo.getByText('Choose Dismiss flag',{exact:false}).waitFor();
      await demo.getByRole('button',{name:'Finish example'}).click();
      await demo.waitFor({state:'detached'});
      await example.press('Enter');
      await demo.waitFor();
      assert.equal(await demo.getByRole('status').innerText(),'');
      await p.keyboard.press('Escape');
      await demo.waitFor({state:'detached'});
      p.off('request',watch);
      assert.deepEqual(requests,[]);
      assert.deepEqual(await demoState(),original);
      console.log('PASS isolated example, both choices, keyboard and reset:',bucket);
    }
    console.log('PASS',bucket,elapsed,'ms');
    if(bucket==='no_matches') {
      await p.getByTestId('button-adjust-settings').click();
      await p.getByTestId('switch-match-phone').waitFor();
      await layout(p);
      await p.getByTestId('switch-match-email').click();
      await p.getByText('With only address matching on',{exact:false}).waitFor();
      await p.getByTestId('switch-match-sku').click();
      assert.equal(await p.getByText('With only address matching on',{exact:false}).count(),0);
      await p.getByTestId('button-save-settings').click();
      await p.getByText('Settings saved',{exact:true}).first().waitFor();
      assert.deepEqual(await rows('select match_email,match_sku from detection_settings where shop_domain=$1',[shop]),[{match_email:false,match_sku:true}]);
      await p.getByTestId('tab-notifications').click();
      await p.getByText('Not Registered',{exact:true}).waitFor();
      assert.doesNotMatch(await p.locator('main').innerText(),/reinstall/i);
      await p.getByRole('button',{name:'Open navigation'}).click();
      await p.getByRole('link',{name:'Subscription'}).click();
      await p.getByText('Plan Comparison').waitFor();
      await layout(p);
      assert.match(await p.locator('main').innerText(),/first 60-day scan is included/);
      assert.match(await p.locator('main').innerText(),/Same matching rules as Unlimited, including SKU/);
      assert.match(await p.locator('main').innerText(),/Optional email and Slack alerts/);
      assert.match(await p.locator('main').innerText(),/\$7\.99\/month/);
      await p.goto(base);
      await p.getByText('Matching rules: shipping address, SKU',{exact:false}).waitFor();
      await rows('update detection_settings set match_address=false,match_sku=false where shop_domain=$1',[shop]);
      await p.reload();
      await p.getByTestId('button-configure-detection').waitFor();
      assert.equal(await p.getByText('Waiting for the first new order',{exact:false}).count(),0);
    }
    assert.deepEqual(operations,[]);
    assert.deepEqual(await rows('select monthly_order_count from subscriptions'),[{monthly_order_count:0}]);
    await p.close();
    // Reset just this synthetic shop inside the disposable cluster.
    for (const table of ['product_events','audit_logs','orders','historical_scan_runs','detection_settings']) {
      await rows(`delete from ${table} where shop_domain=$1`,[shop]);
    }
  }
  history = undefined;
  await rows("delete from webhook_deliveries where shop_domain=$1 and delivery_id in ('other-topic','failed-create')",[shop]);
  await deliver(1075,false);
  await deliver(1076);
  await deliver(1077);
  assert.deepEqual(await rows('select delivery_id,status from webhook_deliveries order by delivery_id'),
    ['fixture-1076','fixture-1077'].map(delivery_id=>({delivery_id,status:'processed'})));
  const found = await rows('select * from orders order by shopify_order_id');
  assert.equal(found.length,2);
  const [first,second] = found;
  assert.equal(first.shopify_order_id,'1076');
  assert.equal(first.is_flagged,false);
  assert.equal(second.shopify_order_id,'1077');
  assert.equal(second.is_flagged,true);
  assert.equal(second.duplicate_of_order_id,first.id);
  assert.equal(second.match_confidence,70);
  assert.deepEqual([...tags],['VIP','warehouse-a',marker]);
  tags.add('packed');
  console.log('PASS invalid webhook rejected; two signed jobs completed; second flagged at 70; simulated tagsAdd');

  // Age just this fixture. Do not force the prompt: it must need review evidence.
  await rows("update subscriptions set created_at=now()-interval '4 days' where shopify_shop_domain=$1",[shop]);
  const page = await newPage();
  const prompt = () => page.waitForResponse(r=>r.url()===base+'/api/review-prompt' && r.request().method()==='GET');
  const before = prompt();
  await page.goto(base);
  assert.equal((await (await before).json()).showPrompt,false);
  await page.getByText('Shopify has sent a new order',{exact:false}).waitFor();
  await page.getByTestId(`row-order-${second.id}`).click();
  const liveDialog=page.getByTestId('dialog-order-details');
  await checkPair(liveDialog,1077,1076);
  assert.doesNotMatch(await liveDialog.innerText(),/Selected rules for new orders|Review matching rules/);
  assert.match(await liveDialog.innerText(),/SKU data missing/);
  const compareUrl=`${base}/api/orders/${second.id}/comparison`;
  assert.equal((await localFetch(compareUrl)).status,401);
  const compare=async()=>{
    const r=await localFetch(compareUrl,{headers:{authorization:'Bearer dev-token'}});
    assert.equal(r.status,200);
    assert.match(r.headers.get('cache-control'),/no-store/);
    return r.json();
  };
  assert.equal((await compare()).orderNumber,'1076');
  await page.getByTestId('button-close-details').click();
  await liveDialog.waitFor({state:'detached'});
  await rows('update orders set shop_domain=$1 where id=$2',[otherShop,first.id]);
  assert.equal(await compare(),null);
  await rows('update orders set shop_domain=$1 where id=$2',[shop,first.id]);
  await rows('update orders set duplicate_of_order_id=id where id=$1',[second.id]);
  assert.equal(await compare(),null);
  await rows('update orders set duplicate_of_order_id=$1 where id=$2',[first.id,second.id]);
  await rows('delete from orders where id=$1',[first.id]);
  await page.getByTestId(`row-order-${second.id}`).click();
  await liveDialog.getByText('The matching order is unavailable.',{exact:false}).waitFor();
  assert.equal(await liveDialog.locator('a[href*="/admin/orders/"]').count(),1);
  assert.doesNotMatch(await liveDialog.innerText(),/1076/);
  // Restore the synthetic row to exercise the existing dismissal checks unmodified.
  await rows('insert into orders select * from json_populate_record(null::orders,$1)',[JSON.stringify(first)]);
  console.log('PASS signed-in comparison, scoped links, no self, foreign or deleted peer');
  await page.getByTestId('button-dismiss-order').click();
  const response = page.waitForResponse(r=>r.url()===`${base}/api/orders/${second.id}/dismiss` && r.request().method()==='POST');
  await page.getByTestId('button-confirm-dismiss').click();
  assert.equal((await (await response).json()).tagRemoval,'confirmed');
  await page.getByText('is no longer flagged',{exact:false}).first().waitFor();
  assert.equal(await compare(),null);
  await page.getByTestId(`row-order-${second.id}`).waitFor({state:'detached'});
  assert.deepEqual(await rows('select shopify_order_id,is_flagged,resolved_by from orders order by shopify_order_id'),[
    {shopify_order_id:'1076',is_flagged:false,resolved_by:null},
    {shopify_order_id:'1077',is_flagged:false,resolved_by:'manual_dashboard'}]);
  const audit = await rows('select action, details from audit_logs where order_id=$1',[second.id]);
  assert.deepEqual(audit.map(r=>[r.action,r.details.tagRemoval]),[['dismissed','confirmed']]);
  await until(async () => (await rows("select id from product_events where event_name='match_review_opened' and shop_domain=$1",[shop])).length===1, 'review event');
  await page.setViewportSize({width:390,height:844});
  const eligible = prompt();
  await page.reload();
  assert.equal((await (await eligible).json()).showPrompt,true);
  const defer = page.waitForResponse(r=>r.url()===base+'/api/review-prompt' && r.request().method()==='POST');
  // Deferring invalidates the query. Finish that GET before observing a fresh page load.
  const refreshed = prompt();
  await page.getByRole('button',{name:'Maybe later'}).click();
  assert.equal((await (await defer).json()).prompt.showPrompt,false);
  assert.equal((await (await refreshed).json()).showPrompt,false);
  const after = prompt();
  await page.reload();
  assert.equal((await (await after).json()).showPrompt,false);
  assert.deepEqual(await rows('select review_prompt_deferred_until > now() as deferred, shopify_charge_id from subscriptions'),[{deferred:true,shopify_charge_id:null}]);
  assert.deepEqual(operations,['tagsAdd','tagsRemove']);
  assert.deepEqual([...tags],['VIP','warehouse-a','packed']);
  assert.deepEqual(failures,[]);
  console.log('PASS Chromium dismissal, audit and DB readback; existing and concurrent tags retained in Shopify simulation');
  console.log('PASS review prompt hidden before review, visible on mobile after review, deferred across reload');
}

try {
  await run();
} finally {
  historyGate?.resolve();
  try {
    await browser?.close();
    await vite?.close();
    if (server?.listening) await new Promise(resolve=>server.close(resolve));
    await queue?.stop();
    await pool?.end();
  } finally {
    if (postgres?.pid && postgres.exitCode===null && postgres.signalCode===null) {
      const stopped = once(postgres,'exit');
      postgres.kill('SIGINT');
      await stopped;
    }
    rmSync(root,{recursive:true,force:true});
    assert(!existsSync(root) && !server?.listening && !browser?.isConnected());
    console.log('PASS temporary database, listener and browser closed');
  }
}
