"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.DockvantaClient = exports.DockvantaApiError = exports.DEFAULT_MAX_RETRY_DELAY_MS = exports.DEFAULT_INITIAL_RETRY_DELAY_MS = exports.DEFAULT_MAX_RETRIES = exports.MAX_AVAILABILITY_SKUS_PER_REQUEST = exports.DEFAULT_USER_AGENT = exports.DEFAULT_BASE_URL = void 0;
exports.normalizeSkuList = normalizeSkuList;
exports.chunkArray = chunkArray;
exports.parseRetryAfterMs = parseRetryAfterMs;
exports.DEFAULT_BASE_URL = 'https://api.dockvanta.com';
exports.DEFAULT_USER_AGENT = 'dockvanta-warehouse-sync-action/1.0.0';
exports.MAX_AVAILABILITY_SKUS_PER_REQUEST = 50;
exports.DEFAULT_MAX_RETRIES = 3;
exports.DEFAULT_INITIAL_RETRY_DELAY_MS = 500;
exports.DEFAULT_MAX_RETRY_DELAY_MS = 30_000;
class DockvantaApiError extends Error {
    status;
    statusText;
    code;
    retryAfterMs;
    requestId;
    constructor(message, details) {
        super(message);
        this.name = 'DockvantaApiError';
        this.status = details.status;
        this.statusText = details.statusText;
        this.code = details.code;
        this.retryAfterMs = details.retryAfterMs;
        this.requestId = details.requestId;
    }
}
exports.DockvantaApiError = DockvantaApiError;
function normalizeSkuList(skus) {
    const rawTokens = Array.isArray(skus)
        ? skus
        : skus.split(/[\s,]+/);
    const seen = new Set();
    const normalized = [];
    for (const raw of rawTokens) {
        const trimmed = raw.trim();
        if (trimmed && !seen.has(trimmed)) {
            seen.add(trimmed);
            normalized.push(trimmed);
        }
    }
    return normalized;
}
function chunkArray(items, size) {
    if (!Number.isInteger(size) || size < 1) {
        throw new Error('chunk size must be >= 1');
    }
    const chunks = [];
    for (let i = 0; i < items.length; i += size) {
        chunks.push(items.slice(i, i + size));
    }
    return chunks;
}
function parseRetryAfterMs(headerValue, nowMs = Date.now()) {
    if (!headerValue) {
        return undefined;
    }
    const trimmed = headerValue.trim();
    if (!trimmed) {
        return undefined;
    }
    if (/^\d+(\.\d+)?$/.test(trimmed)) {
        const seconds = Number(trimmed);
        return Number.isFinite(seconds) && seconds >= 0 ? Math.ceil(seconds * 1000) : undefined;
    }
    const parsedMs = Date.parse(trimmed);
    if (!Number.isNaN(parsedMs)) {
        return Math.max(0, parsedMs - nowMs);
    }
    return undefined;
}
function normalizeBaseUrl(rawBaseUrl) {
    const value = (rawBaseUrl?.trim() || exports.DEFAULT_BASE_URL).replace(/\/+$/, '');
    let parsed;
    try {
        parsed = new URL(value);
    }
    catch {
        throw new Error(`Invalid base-url: "${value}"`);
    }
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
        throw new Error(`Unsupported base-url protocol "${parsed.protocol}". Expected https: or http:.`);
    }
    return value;
}
function defaultSleep(ms) {
    if (ms <= 0) {
        return Promise.resolve();
    }
    return new Promise((resolve) => setTimeout(resolve, ms));
}
function buildQueryString(params) {
    const qs = new URLSearchParams();
    for (const [key, value] of Object.entries(params)) {
        if (value !== undefined && value !== '') {
            qs.set(key, String(value));
        }
    }
    const encoded = qs.toString();
    return encoded ? `?${encoded}` : '';
}
async function parseResponseBody(response) {
    if (response.status === 204 || response.status === 205) {
        return undefined;
    }
    const text = await response.text();
    if (!text) {
        return undefined;
    }
    const contentType = response.headers.get('content-type')?.toLowerCase() ?? '';
    if (contentType.includes('json') || text.startsWith('{') || text.startsWith('[')) {
        try {
            return JSON.parse(text);
        }
        catch {
            return text;
        }
    }
    return text;
}
function extractErrorDetails(status, statusText, body) {
    if (body && typeof body === 'object') {
        const obj = body;
        const detail = typeof obj.detail === 'string' ? obj.detail : undefined;
        const message = typeof obj.message === 'string' ? obj.message : undefined;
        const title = typeof obj.title === 'string' ? obj.title : undefined;
        const error = typeof obj.error === 'string' ? obj.error : undefined;
        const code = typeof obj.code === 'string'
            ? obj.code
            : typeof obj.errorCode === 'string'
                ? obj.errorCode
                : undefined;
        return {
            message: detail ?? message ?? title ?? error ?? `DockVanta API error ${status} ${statusText}`.trim(),
            code,
        };
    }
    if (typeof body === 'string' && body.trim()) {
        return { message: body.trim() };
    }
    return { message: `DockVanta API error ${status} ${statusText}`.trim() };
}
class DockvantaClient {
    apiKey;
    baseUrl;
    maxRetries;
    initialRetryDelayMs;
    maxRetryDelayMs;
    timeoutMs;
    userAgent;
    fetchFn;
    sleepFn;
    constructor(config) {
        const apiKey = config.apiKey?.trim();
        if (!apiKey) {
            throw new Error('api-key must be a non-empty string.');
        }
        this.apiKey = apiKey;
        this.baseUrl = normalizeBaseUrl(config.baseUrl);
        this.maxRetries = config.maxRetries ?? exports.DEFAULT_MAX_RETRIES;
        this.initialRetryDelayMs = config.initialRetryDelayMs ?? exports.DEFAULT_INITIAL_RETRY_DELAY_MS;
        this.maxRetryDelayMs = config.maxRetryDelayMs ?? exports.DEFAULT_MAX_RETRY_DELAY_MS;
        this.timeoutMs = config.timeoutMs ?? 30_000;
        this.userAgent = config.userAgent ?? exports.DEFAULT_USER_AGENT;
        this.fetchFn = config.fetch ?? globalThis.fetch;
        this.sleepFn = config.sleep ?? defaultSleep;
        if (typeof this.fetchFn !== 'function') {
            throw new Error('No fetch implementation available.');
        }
    }
    async request(method, path, body) {
        const url = `${this.baseUrl}${path.startsWith('/') ? path : `/${path}`}`;
        for (let attempt = 0;; attempt++) {
            const headers = new Headers();
            headers.set('Accept', 'application/json');
            headers.set('User-Agent', this.userAgent);
            headers.set('X-Dockvanta-Api-Key', this.apiKey);
            if (body !== undefined) {
                headers.set('Content-Type', 'application/json');
            }
            const controller = new AbortController();
            const timer = this.timeoutMs > 0
                ? setTimeout(() => controller.abort(new Error(`Request timed out after ${this.timeoutMs}ms`)), this.timeoutMs)
                : undefined;
            let response;
            try {
                response = await this.fetchFn(url, {
                    method,
                    headers,
                    body: body !== undefined ? JSON.stringify(body) : undefined,
                    signal: controller.signal,
                });
            }
            finally {
                if (timer !== undefined) {
                    clearTimeout(timer);
                }
            }
            if (response.status === 429) {
                const retryAfterMs = parseRetryAfterMs(response.headers.get('retry-after'));
                if (attempt < this.maxRetries) {
                    const fallbackDelay = this.initialRetryDelayMs * Math.pow(2, attempt);
                    const delayMs = Math.min(retryAfterMs ?? fallbackDelay, this.maxRetryDelayMs);
                    await this.sleepFn(delayMs);
                    continue;
                }
                const errBody = await parseResponseBody(response);
                const extracted = extractErrorDetails(response.status, response.statusText, errBody);
                throw new DockvantaApiError(extracted.message, {
                    status: response.status,
                    statusText: response.statusText,
                    code: extracted.code,
                    retryAfterMs,
                    requestId: response.headers.get('x-request-id') ?? undefined,
                });
            }
            const parsedBody = await parseResponseBody(response);
            if (!response.ok) {
                const extracted = extractErrorDetails(response.status, response.statusText, parsedBody);
                throw new DockvantaApiError(extracted.message, {
                    status: response.status,
                    statusText: response.statusText,
                    code: extracted.code,
                    requestId: response.headers.get('x-request-id') ?? undefined,
                });
            }
            return {
                data: parsedBody,
                headers: response.headers,
                status: response.status,
            };
        }
    }
    async getMe() {
        const { data } = await this.request('GET', '/api/v1/me');
        return data;
    }
    async getAvailability(skus) {
        const normalized = normalizeSkuList(skus);
        if (normalized.length === 0) {
            return { items: [], as_of: new Date().toISOString() };
        }
        const mergedItems = [];
        let latestAsOf = '';
        for (const chunk of chunkArray(normalized, exports.MAX_AVAILABILITY_SKUS_PER_REQUEST)) {
            const qs = buildQueryString({ skus: chunk.join(',') });
            const { data } = await this.request('GET', `/api/v1/availability${qs}`);
            if (Array.isArray(data?.items)) {
                mergedItems.push(...data.items);
            }
            if (data?.as_of) {
                latestAsOf = data.as_of;
            }
        }
        return {
            items: mergedItems,
            as_of: latestAsOf || new Date().toISOString(),
        };
    }
    async createOrder(payload) {
        const { data } = await this.request('POST', '/api/v1/orders', payload);
        return data;
    }
    async listProducts(params = {}) {
        const qs = buildQueryString({
            search: params.search,
            status: params.status,
            limit: params.limit,
            page: params.page,
        });
        const { data, headers } = await this.request('GET', `/api/v1/products${qs}`);
        const items = Array.isArray(data) ? data : [];
        const rawTotal = headers.get('x-total-count');
        let totalCount = items.length;
        if (rawTotal !== null) {
            const parsed = Number(rawTotal.trim());
            if (Number.isInteger(parsed) && parsed >= 0) {
                totalCount = parsed;
            }
        }
        const page = params.page ?? 1;
        const effectiveLimit = params.limit ?? Math.max(items.length, 1);
        return {
            items,
            totalCount,
            page,
            limit: params.limit ?? items.length,
            hasMore: items.length > 0 ? page * effectiveLimit < totalCount : false,
        };
    }
}
exports.DockvantaClient = DockvantaClient;
