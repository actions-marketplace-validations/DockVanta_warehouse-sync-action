import {
  createDefaultLogger,
  EnvMap,
  getInput,
  Logger,
  parseBooleanInput,
  parseIntegerInput,
  parseNumberInput,
  setOutput,
} from './actions';
import {
  AvailabilityItem,
  AvailabilityResponse,
  DockvantaClient,
  normalizeSkuList,
} from './client';

export type SupportedAction = 'me' | 'check-availability' | 'push-order' | 'list-products';

export interface ShortageDetail {
  sku: string;
  known: boolean;
  availableQty: number;
  requiredQty: number;
  reason: 'unknown_sku' | 'missing_from_response' | 'insufficient_qty';
}

export interface RunActionOptions {
  env?: EnvMap;
  logger?: Logger;
  fetch?: typeof globalThis.fetch;
  sleep?: (ms: number) => Promise<void>;
}

export interface RunActionResult {
  action: SupportedAction;
  outputs: Record<string, string>;
  shortages?: ShortageDetail[];
}

export function evaluateAvailabilityShortages(
  requestedSkus: readonly string[],
  availability: AvailabilityResponse,
  minQty: number,
): ShortageDetail[] {
  const bySku = new Map<string, AvailabilityItem>();
  for (const item of availability.items ?? []) {
    if (item && typeof item.sku === 'string') {
      bySku.set(item.sku, item);
    }
  }

  const shortages: ShortageDetail[] = [];
  for (const sku of requestedSkus) {
    const item = bySku.get(sku);
    if (!item) {
      shortages.push({
        sku,
        known: false,
        availableQty: 0,
        requiredQty: minQty,
        reason: 'missing_from_response',
      });
      continue;
    }
    const availableQty = Number(item.available_qty ?? 0);
    if (!item.known) {
      shortages.push({
        sku,
        known: false,
        availableQty,
        requiredQty: minQty,
        reason: 'unknown_sku',
      });
      continue;
    }
    if (!Number.isFinite(availableQty) || availableQty < minQty) {
      shortages.push({
        sku,
        known: true,
        availableQty: Number.isFinite(availableQty) ? availableQty : 0,
        requiredQty: minQty,
        reason: 'insufficient_qty',
      });
    }
  }

  return shortages;
}

export async function runAction(options: RunActionOptions = {}): Promise<RunActionResult> {
  const env = options.env ?? process.env;
  const logger = options.logger ?? createDefaultLogger();

  const rawAction = getInput('action', env, { required: true });
  const apiKey = getInput('api-key', env, { required: true });
  logger.mask(apiKey);

  const baseUrl = getInput('base-url', env);
  const maxRetries = parseIntegerInput(getInput('max-retries', env), 3, 'max-retries', { min: 0, max: 10 }) ?? 3;
  const timeoutMs = parseIntegerInput(getInput('timeout-ms', env), 30_000, 'timeout-ms', { min: 100, max: 300_000 }) ?? 30_000;

  const client = new DockvantaClient({
    apiKey,
    baseUrl: baseUrl || undefined,
    maxRetries,
    timeoutMs,
    fetch: options.fetch,
    sleep: options.sleep,
  });

  const emitOutputs = (outputs: Record<string, string>) => {
    for (const [key, val] of Object.entries(outputs)) {
      setOutput(key, val, env);
    }
  };

  switch (rawAction) {
    case 'me': {
      const me = await client.getMe();
      const outputs = {
        result: JSON.stringify(me),
      };
      emitOutputs(outputs);
      logger.info(`Authenticated as DockVanta tenant "${me.tenantName}" (${me.tenantSlug}).`);
      return { action: 'me', outputs };
    }

    case 'check-availability': {
      const skusRaw = getInput('skus', env, { required: true });
      const skuList = normalizeSkuList(skusRaw);
      if (skuList.length === 0) {
        throw new Error('Input "skus" must contain at least one non-empty SKU.');
      }
      const minQty = parseNumberInput(getInput('min-qty', env), 1, 'min-qty', { min: 0 });
      const failOnShort = parseBooleanInput(getInput('fail-on-short', env), false, 'fail-on-short');

      const availability = await client.getAvailability(skuList);
      const shortages = evaluateAvailabilityShortages(skuList, availability, minQty);
      const shortSkus = shortages.map((s) => s.sku);
      const hasShortages = shortages.length > 0;

      const outputs = {
        result: JSON.stringify(availability),
        'short-skus': shortSkus.join(','),
        'has-shortages': hasShortages ? 'true' : 'false',
      };
      emitOutputs(outputs);

      if (hasShortages) {
        const summary = shortages
          .map((s) => `${s.sku} (${s.reason}: available=${s.availableQty}, required=${s.requiredQty})`)
          .join('; ');
        if (failOnShort) {
          throw new Error(`DockVanta availability gate failed: ${summary}`);
        }
        logger.warning(`DockVanta availability shortages detected: ${summary}`);
      } else {
        logger.info(`All ${skuList.length} SKU(s) meet min-qty=${minQty} in DockVanta.`);
      }

      return { action: 'check-availability', outputs, shortages };
    }

    case 'push-order': {
      const orderJsonRaw = getInput('order-json', env, { required: true });
      let parsedOrder: unknown;
      try {
        parsedOrder = JSON.parse(orderJsonRaw);
      } catch (err) {
        const detail = err instanceof Error ? err.message : String(err);
        throw new Error(`Invalid JSON in "order-json": ${detail}`);
      }
      if (!parsedOrder || typeof parsedOrder !== 'object' || Array.isArray(parsedOrder)) {
        throw new Error('Input "order-json" must be a JSON object.');
      }

      const created = await client.createOrder(parsedOrder as Record<string, unknown>);
      const outputs = {
        result: JSON.stringify(created),
        'order-id': created.id ? String(created.id) : '',
        'order-number': created.orderNumber ? String(created.orderNumber) : '',
      };
      emitOutputs(outputs);
      logger.info(`Created DockVanta order ${created.orderNumber || created.id}.`);
      return { action: 'push-order', outputs };
    }

    case 'list-products': {
      const search = getInput('search', env) || undefined;
      const status = getInput('status', env) || undefined;
      const limit = parseIntegerInput(getInput('limit', env), undefined, 'limit', { min: 1, max: 200 });
      const page = parseIntegerInput(getInput('page', env), undefined, 'page', { min: 1 });

      const paged = await client.listProducts({ search, status, limit, page });
      const outputs = {
        result: JSON.stringify(paged),
        'total-count': String(paged.totalCount),
      };
      emitOutputs(outputs);
      logger.info(`Fetched ${paged.items.length} DockVanta product(s) (totalCount=${paged.totalCount}).`);
      return { action: 'list-products', outputs };
    }

    default:
      throw new Error(
        `Unsupported action "${rawAction}". Expected one of: me, check-availability, push-order, list-products.`,
      );
  }
}
