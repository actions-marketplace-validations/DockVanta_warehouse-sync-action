"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.evaluateAvailabilityShortages = evaluateAvailabilityShortages;
exports.runAction = runAction;
const actions_1 = require("./actions");
const client_1 = require("./client");
function evaluateAvailabilityShortages(requestedSkus, availability, minQty) {
    const bySku = new Map();
    for (const item of availability.items ?? []) {
        if (item && typeof item.sku === 'string') {
            bySku.set(item.sku, item);
        }
    }
    const shortages = [];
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
async function runAction(options = {}) {
    const env = options.env ?? process.env;
    const logger = options.logger ?? (0, actions_1.createDefaultLogger)();
    const rawAction = (0, actions_1.getInput)('action', env, { required: true });
    const apiKey = (0, actions_1.getInput)('api-key', env, { required: true });
    logger.mask(apiKey);
    const baseUrl = (0, actions_1.getInput)('base-url', env);
    const maxRetries = (0, actions_1.parseIntegerInput)((0, actions_1.getInput)('max-retries', env), 3, 'max-retries', { min: 0, max: 10 }) ?? 3;
    const timeoutMs = (0, actions_1.parseIntegerInput)((0, actions_1.getInput)('timeout-ms', env), 30_000, 'timeout-ms', { min: 100, max: 300_000 }) ?? 30_000;
    const client = new client_1.DockvantaClient({
        apiKey,
        baseUrl: baseUrl || undefined,
        maxRetries,
        timeoutMs,
        fetch: options.fetch,
        sleep: options.sleep,
    });
    const emitOutputs = (outputs) => {
        for (const [key, val] of Object.entries(outputs)) {
            (0, actions_1.setOutput)(key, val, env);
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
            const skusRaw = (0, actions_1.getInput)('skus', env, { required: true });
            const skuList = (0, client_1.normalizeSkuList)(skusRaw);
            if (skuList.length === 0) {
                throw new Error('Input "skus" must contain at least one non-empty SKU.');
            }
            const minQty = (0, actions_1.parseNumberInput)((0, actions_1.getInput)('min-qty', env), 1, 'min-qty', { min: 0 });
            const failOnShort = (0, actions_1.parseBooleanInput)((0, actions_1.getInput)('fail-on-short', env), false, 'fail-on-short');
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
            }
            else {
                logger.info(`All ${skuList.length} SKU(s) meet min-qty=${minQty} in DockVanta.`);
            }
            return { action: 'check-availability', outputs, shortages };
        }
        case 'push-order': {
            const orderJsonRaw = (0, actions_1.getInput)('order-json', env, { required: true });
            let parsedOrder;
            try {
                parsedOrder = JSON.parse(orderJsonRaw);
            }
            catch (err) {
                const detail = err instanceof Error ? err.message : String(err);
                throw new Error(`Invalid JSON in "order-json": ${detail}`);
            }
            if (!parsedOrder || typeof parsedOrder !== 'object' || Array.isArray(parsedOrder)) {
                throw new Error('Input "order-json" must be a JSON object.');
            }
            const created = await client.createOrder(parsedOrder);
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
            const search = (0, actions_1.getInput)('search', env) || undefined;
            const status = (0, actions_1.getInput)('status', env) || undefined;
            const limit = (0, actions_1.parseIntegerInput)((0, actions_1.getInput)('limit', env), undefined, 'limit', { min: 1, max: 200 });
            const page = (0, actions_1.parseIntegerInput)((0, actions_1.getInput)('page', env), undefined, 'page', { min: 1 });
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
            throw new Error(`Unsupported action "${rawAction}". Expected one of: me, check-availability, push-order, list-products.`);
    }
}
