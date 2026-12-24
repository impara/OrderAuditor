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
  browser = await chromium.launch({executablePath:chrome,chromiumSandbox:true,handleSIGINT:false,handleSIGTERM:false});
  const page = await browser.newPage({serviceWorkers:'block'});
  page.setDefaultTimeout(12000);
  await page.route('**/*',r=>new URL(r.request().url()).origin===base ? r.continue() : r.abort());
  page.on('pageerror',e=>failures.push(e.message.slice(0,100)));
  page.on('response',r=>{if(r.status()>=400) failures.push(`${r.status()} ${new URL(r.url()).pathname}`);});
  const prompt = () => page.waitForResponse(r=>r.url()===base+'/api/review-prompt' && r.request().method()==='GET');
  const before = prompt();
  await page.goto(base);
  assert.equal((await (await before).json()).showPrompt,false);
  await page.getByTestId(`row-order-${second.id}`).click();
  await page.getByTestId('button-dismiss-order').click();
  const response = page.waitForResponse(r=>r.url()===`${base}/api/orders/${second.id}/dismiss` && r.request().method()==='POST');
  await page.getByTestId('button-confirm-dismiss').click();
  assert.equal((await (await response).json()).tagRemoval,'confirmed');
  await page.getByText('has been dismissed and removed',{exact:false}).first().waitFor();
  await page.getByTestId(`row-order-${second.id}`).waitFor({state:'detached'});
  assert.deepEqual(await rows('select shopify_order_id,is_flagged,resolved_by from orders order by shopify_order_id'),[
    {shopify_order_id:'1076',is_flagged:false,resolved_by:null},
    {shopify_order_id:'1077',is_flagged:false,resolved_by:'manual_dashboard'}]);
  const audit = await rows('select action, details from audit_logs where order_id=$1',[second.id]);
  assert.deepEqual(audit.map(r=>[r.action,r.details.tagRemoval]),[['dismissed','confirmed']]);
  await until(async () => (await rows("select id from product_events where event_name='match_review_opened' and shop_domain=$1",[shop])).length===1, 'review event');
  await page.setViewportSize({width:390,height:844});
  await page.reload();
  const defer = page.waitForResponse(r=>r.url()===base+'/api/review-prompt' && r.request().method()==='POST');
  await page.getByRole('button',{name:'Maybe later'}).click();
  assert.equal((await (await defer).json()).prompt.showPrompt,false);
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
