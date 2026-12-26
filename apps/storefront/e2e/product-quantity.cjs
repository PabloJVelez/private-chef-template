// From apps/storefront after building: node --test e2e/product-quantity.cjs
// Requires Playwright with Chromium (or CHROMIUM_PATH). Only loopback services are used.
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { createServer } = require('node:http');
const { join, dirname } = require('node:path');
const { test } = require('node:test');
const { chromium } = require('playwright');

const region = { id: 'reg_us', currency_code: 'usd', countries: [{ iso_2: 'us', display_name: 'United States' }] };
const product = {
  id: 'prod_regular', handle: 'regular', title: 'Seasonal meal', images: [], categories: [], metadata: {},
  options: [{ id: 'type', title: 'Type', values: [{ id: 'opt', option_id: 'type', value: 'Lunch' }] }],
  variants: [{
    id: 'variant_regular', title: 'Lunch', sku: 'MEAL', inventory_quantity: 10, manage_inventory: true,
    options: [{ option_id: 'type', value: 'Lunch' }],
    calculated_price: { currency_code: 'usd', calculated_amount: 95, original_amount: 95 },
  }],
};

async function listen(server) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return server.address().port;
}

test('regular products display the entire quantity sent to the cart', async (t) => {
  const api = createServer((req, res) => {
    const path = new URL(req.url, 'http://localhost').pathname;
    const data = path.startsWith('/store/regions') ? { regions: [region], region, count: 1 }
      : path === '/store/products' ? { products: [product], count: 1, offset: 0, limit: 1 }
      : { product_reviews: [], product_review_stats: [], menus: [], experience_types: [], count: 0 };
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify(data));
  });
  let app, browser;
  t.after(async () => {
    await browser?.close();
    if (app?.kill()) await once(app, 'close');
    api.close();
  });
  const backend = 'http://127.0.0.1:' + (await listen(api));
  const probe = createServer();
  const port = await listen(probe);
  await new Promise((resolve) => probe.close(resolve));
  const base = 'http://127.0.0.1:' + port;
  const cli = join(dirname(require.resolve('@react-router/serve/package.json')), 'bin.js');
  app = spawn(process.execPath, [cli, './build/server/index.js'], {
    env: {
      ...process.env, HOST: '127.0.0.1', PORT: String(port), NODE_ENV: 'production', STOREFRONT_URL: base,
      PUBLIC_MEDUSA_API_URL: backend, INTERNAL_MEDUSA_API_URL: backend, MEDUSA_PUBLISHABLE_KEY: 'pk_fixture',
      SESSION_SECRET: 'local-fixture-only', STRIPE_PUBLIC_KEY: '',
    },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
  for await (const chunk of app.stdout.iterator({ destroyOnReturn: false })) {
    if (chunk.toString().includes('[react-router-serve]')) break;
  }
  app.stdout.resume();
  for (const width of [320, 768]) {
    await t.test(width + 'px', async () => {
      const page = await browser.newPage({ viewport: { width, height: 900 } });
      page.setDefaultTimeout(15000);
      await page.route('**/*', (route) =>
        new URL(route.request().url()).origin === base ? route.continue() : route.abort());
      // ProductTemplate resets this form on mount. Wait for that rather than racing hydration.
      await page.addInitScript(() => {
        document.addEventListener('reset', (event) => {
          if (event.target.id === 'addToCartForm') window.productFormReady = true;
        }, true);
      });
      await page.goto(base + '/products/regular');
      await page.waitForFunction(() => window.productFormReady);
      const quantity = page.getByRole('combobox', { name: 'Quantity' });
      await quantity.selectOption('10');
      await quantity.blur();
      const { label, available, required } = await quantity.evaluate(async (select) => {
        await document.fonts.ready;
        const style = getComputedStyle(select);
        const label = select.selectedOptions[0].label;
        const ctx = document.createElement('canvas').getContext('2d');
        ctx.font = style.font;
        return {
          label,
          available: select.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight),
          required: ctx.measureText(label).width,
        };
      });
      assert.ok(available >= required, `"${label}" needs ${required}px but has ${available}px`);
      assert.equal(label, '10');

      const post = page.waitForRequest((request) =>
        request.method() === 'POST' && new URL(request.url()).pathname.startsWith('/api/cart/line-items/create'));
      await page.route('**/api/cart/line-items/create*', (route) => route.fulfill({ status: 204 }));
      await page.getByRole('button', { name: 'Add to cart', exact: true }).click();
      assert.equal(new URLSearchParams((await post).postData()).get('quantity'), '10');
      await page.close();
    });
  }
});
