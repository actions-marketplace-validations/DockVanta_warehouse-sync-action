'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { runAction } = require('../dist/runner.js');
const { MAX_AVAILABILITY_SKUS_PER_REQUEST } = require('../dist/client.js');

function createCaptureLogger() {
  const logs = { info: [], warning: [], error: [], mask: [] };
  return {
    logs,
    logger: {
      info: (m) => logs.info.push(m),
      warning: (m) => logs.warning.push(m),
      error: (m) => logs.error.push(m),
      mask: (v) => logs.mask.push(v),
    },
  };
}

function parseGitHubOutput(filePath) {
  const raw = fs.readFileSync(filePath, 'utf8');
  const lines = raw.split(/\r?\n/);
  const result = {};
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (!line) {
      i++;
      continue;
    }
    const match = /^([^<]+)<<(.+)$/.exec(line);
    assert.ok(match, `Unexpected GITHUB_OUTPUT line: ${line}`);
    const [, name, delimiter] = match;
    const bodyLines = [];
    i++;
    while (i < lines.length && lines[i] !== delimiter) {
      bodyLines.push(lines[i]);
      i++;
    }
    assert.equal(lines[i], delimiter, `Missing closing delimiter for ${name}`);
    result[name] = bodyLines.join('\n');
    i++;
  }
  return result;
}

function withTempOutputFile(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dv-action-test-'));
  const outputPath = path.join(dir, 'github_output.txt');
  fs.writeFileSync(outputPath, '', 'utf8');
  return Promise.resolve()
    .then(() => fn(outputPath))
    .finally(() => {
      fs.rmSync(dir, { recursive: true, force: true });
    });
}

test('action.yml metadata and node20 runtime are properly configured', () => {
  const actionYml = fs.readFileSync(path.join(__dirname, '..', 'action.yml'), 'utf8');
  assert.match(actionYml, /^name:\s*'DockVanta Warehouse Sync'/m);
  assert.match(actionYml, /using:\s*'node20'/);
  assert.match(actionYml, /main:\s*'dist\/index\.js'/);
  assert.match(actionYml, /branding:\s*\r?\n\s+icon:\s*'[^']+'\r?\n\s+color:\s*'[^']+'/);
});

test('me action sends X-Dockvanta-Api-Key, masks key, and writes GITHUB_OUTPUT', async () => {
  await withTempOutputFile(async (outputPath) => {
    const calls = [];
    const { logs, logger } = createCaptureLogger();
    const mockFetch = async (url, init) => {
      calls.push({ url, method: init.method, headers: init.headers });
      return new Response(
        JSON.stringify({
          tenantId: 'ten_1',
          tenantSlug: 'acme',
          tenantName: 'Acme Foods',
          scopes: ['orders:read', 'inventory:read'],
          warehouses: [{ id: 'wh_1', code: 'MAIN', name: 'Main Warehouse' }],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    };

    const res = await runAction({
      env: {
        'INPUT_ACTION': 'me',
        'INPUT_API-KEY': 'dvk_test_secret_123',
        GITHUB_OUTPUT: outputPath,
      },
      logger,
      fetch: mockFetch,
    });

    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, 'https://api.dockvanta.com/api/v1/me');
    assert.equal(calls[0].method, 'GET');
    assert.equal(calls[0].headers.get('x-dockvanta-api-key'), 'dvk_test_secret_123');
    assert.deepEqual(logs.mask, ['dvk_test_secret_123']);

    const ghOut = parseGitHubOutput(outputPath);
    assert.equal(JSON.parse(ghOut.result).tenantSlug, 'acme');
    assert.equal(res.outputs.result, ghOut.result);
  });
});

test('check-availability chunks >50 SKUs and enforces fail-on-short gate', async () => {
  await withTempOutputFile(async (outputPath) => {
    const skus = Array.from({ length: 120 }, (_, idx) => `SKU-${idx + 1}`);
    const requestedChunks = [];

    const mockFetch = async (url) => {
      const parsed = new URL(url);
      const chunkSkus = parsed.searchParams.get('skus').split(',');
      requestedChunks.push(chunkSkus);
      assert.ok(chunkSkus.length <= MAX_AVAILABILITY_SKUS_PER_REQUEST);

      return new Response(
        JSON.stringify({
          items: chunkSkus.map((sku) => ({
            sku,
            known: sku !== 'SKU-99',
            available_qty: sku === 'SKU-12' ? 2 : sku === 'SKU-99' ? 0 : 25,
          })),
          as_of: '2026-12-09T01:00:00Z',
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    };

    // First run with fail-on-short: false -> succeeds but outputs short-skus
    const { logs, logger } = createCaptureLogger();
    const warnResult = await runAction({
      env: {
        'INPUT_ACTION': 'check-availability',
        'INPUT_API-KEY': 'dvk_test_1',
        'INPUT_SKUS': `${skus.join(', ')}, SKU-12`, // includes duplicate SKU-12
        'INPUT_MIN-QTY': '5',
        'INPUT_FAIL-ON-SHORT': 'false',
        GITHUB_OUTPUT: outputPath,
      },
      logger,
      fetch: mockFetch,
    });

    assert.equal(requestedChunks.length, 3);
    assert.deepEqual(
      requestedChunks.map((c) => c.length),
      [50, 50, 20],
    );
    assert.equal(warnResult.outputs['has-shortages'], 'true');
    assert.equal(warnResult.outputs['short-skus'], 'SKU-12,SKU-99');
    assert.equal(logs.warning.length, 1);

    const ghOut = parseGitHubOutput(outputPath);
    assert.equal(ghOut['short-skus'], 'SKU-12,SKU-99');
    assert.equal(ghOut['has-shortages'], 'true');

    // Second run with fail-on-short: true -> throws shortage gate error
    await assert.rejects(
      () =>
        runAction({
          env: {
            'INPUT_ACTION': 'check-availability',
            'INPUT_API-KEY': 'dvk_test_1',
            'INPUT_SKUS': 'SKU-12\nSKU-99\nSKU-1',
            'INPUT_MIN-QTY': '5',
            'INPUT_FAIL-ON-SHORT': 'true',
          },
          logger: createCaptureLogger().logger,
          fetch: mockFetch,
        }),
      /DockVanta availability gate failed:.*SKU-12.*SKU-99/,
    );
  });
});

test('check-availability passes fail-on-short when all SKUs meet min-qty', async () => {
  const mockFetch = async () =>
    new Response(
      JSON.stringify({
        items: [
          { sku: 'A-1', known: true, available_qty: 10 },
          { sku: 'A-2', known: true, available_qty: 5 },
        ],
        as_of: '2026-12-09T01:00:00Z',
      }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    );

  const res = await runAction({
    env: {
      'INPUT_ACTION': 'check-availability',
      'INPUT_API-KEY': 'dvk_test_1',
      'INPUT_SKUS': 'A-1, A-2',
      'INPUT_MIN-QTY': '5',
      'INPUT_FAIL-ON-SHORT': 'true',
    },
    logger: createCaptureLogger().logger,
    fetch: mockFetch,
  });

  assert.equal(res.outputs['has-shortages'], 'false');
  assert.equal(res.outputs['short-skus'], '');
});

test('retries on HTTP 429 honoring Retry-After header', async () => {
  let attempts = 0;
  const sleeps = [];

  const mockFetch = async () => {
    attempts++;
    if (attempts === 1) {
      return new Response(JSON.stringify({ message: 'Rate limited' }), {
        status: 429,
        headers: { 'content-type': 'application/json', 'retry-after': '2' },
      });
    }
    return new Response(
      JSON.stringify({
        tenantId: 'ten_1',
        tenantSlug: 'acme',
        tenantName: 'Acme',
        scopes: [],
        warehouses: [],
      }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    );
  };

  const res = await runAction({
    env: {
      'INPUT_ACTION': 'me',
      'INPUT_API-KEY': 'dvk_retry_key',
      'INPUT_MAX-RETRIES': '2',
    },
    logger: createCaptureLogger().logger,
    fetch: mockFetch,
    sleep: async (ms) => {
      sleeps.push(ms);
    },
  });

  assert.equal(attempts, 2);
  assert.deepEqual(sleeps, [2000]);
  assert.equal(JSON.parse(res.outputs.result).tenantSlug, 'acme');
});

test('push-order posts to /api/v1/orders and emits order-id and order-number', async () => {
  await withTempOutputFile(async (outputPath) => {
    let capturedBody;
    const mockFetch = async (url, init) => {
      assert.equal(url, 'https://sandbox.dockvanta.com/api/v1/orders');
      assert.equal(init.method, 'POST');
      capturedBody = JSON.parse(init.body);
      return new Response(
        JSON.stringify({
          id: 'ord_999',
          orderNumber: 'ORD-2026-42',
          status: 'received',
        }),
        { status: 201, headers: { 'content-type': 'application/json' } },
      );
    };

    const res = await runAction({
      env: {
        'INPUT_ACTION': 'push-order',
        'INPUT_API-KEY': 'dvk_order_key',
        'INPUT_BASE-URL': 'https://sandbox.dockvanta.com/',
        'INPUT_ORDER-JSON': JSON.stringify({
          customerId: 'cust_1',
          warehouseId: 'wh_1',
          orderNumber: 'ORD-2026-42',
        }),
        GITHUB_OUTPUT: outputPath,
      },
      logger: createCaptureLogger().logger,
      fetch: mockFetch,
    });

    assert.equal(capturedBody.orderNumber, 'ORD-2026-42');
    assert.equal(res.outputs['order-id'], 'ord_999');
    assert.equal(res.outputs['order-number'], 'ORD-2026-42');
    const ghOut = parseGitHubOutput(outputPath);
    assert.equal(ghOut['order-id'], 'ord_999');
  });
});

test('list-products passes query params and reads X-Total-Count', async () => {
  const mockFetch = async (url) => {
    const parsed = new URL(url);
    assert.equal(parsed.pathname, '/api/v1/products');
    assert.equal(parsed.searchParams.get('search'), 'salmon');
    assert.equal(parsed.searchParams.get('status'), 'active');
    assert.equal(parsed.searchParams.get('limit'), '25');
    assert.equal(parsed.searchParams.get('page'), '2');

    return new Response(
      JSON.stringify([{ id: 'prod_1', sku: 'SAL-01', name: 'Salmon', productType: 'stock', isNonStock: false, status: 'active' }]),
      {
        status: 200,
        headers: {
          'content-type': 'application/json',
          'x-total-count': '42',
        },
      },
    );
  };

  const res = await runAction({
    env: {
      'INPUT_ACTION': 'list-products',
      'INPUT_API-KEY': 'dvk_prod_key',
      'INPUT_SEARCH': 'salmon',
      'INPUT_STATUS': 'active',
      'INPUT_LIMIT': '25',
      'INPUT_PAGE': '2',
    },
    logger: createCaptureLogger().logger,
    fetch: mockFetch,
  });

  assert.equal(res.outputs['total-count'], '42');
  const parsedResult = JSON.parse(res.outputs.result);
  assert.equal(parsedResult.totalCount, 42);
  assert.equal(parsedResult.hasMore, false); // 2 * 25 >= 42
  assert.equal(parsedResult.items[0].sku, 'SAL-01');
});

test('429 retry exhaustion throws DockvantaApiError without leaking apiKey', async () => {
  let attempts = 0;
  const mockFetch = async () => {
    attempts++;
    return new Response(JSON.stringify({ message: 'Too many requests' }), {
      status: 429,
      headers: { 'content-type': 'application/json', 'retry-after': '1' },
    });
  };

  await assert.rejects(
    () =>
      runAction({
        env: {
          'INPUT_ACTION': 'me',
          'INPUT_API-KEY': 'dvk_super_secret_token',
          'INPUT_MAX-RETRIES': '2',
        },
        logger: createCaptureLogger().logger,
        fetch: mockFetch,
        sleep: async () => {},
      }),
    (err) => {
      assert.equal(err.status, 429);
      assert.ok(!err.message.includes('dvk_super_secret_token'));
      return true;
    },
  );
  assert.equal(attempts, 3);
});

test('dist/index.js runs cleanly with zero node_modules and exits 1 on bad action', () => {
  const { spawnSync } = require('node:child_process');
  const res = spawnSync(process.execPath, [path.join(__dirname, '..', 'dist', 'index.js')], {
    env: {
      ...process.env,
      'INPUT_ACTION': 'unknown-op',
      'INPUT_API-KEY': 'dvk_test',
    },
    encoding: 'utf8',
  });
  assert.equal(res.status, 1);
  assert.match(res.stdout, /::add-mask::dvk_test/);
  assert.match(res.stderr, /::error::Unsupported action "unknown-op"/);
});

