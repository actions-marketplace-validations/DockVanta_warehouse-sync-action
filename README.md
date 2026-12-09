# DockVanta Warehouse Sync — GitHub Action

Official GitHub Marketplace Action for [DockVanta WMS](https://dockvanta.com/integrations/github-actions/). Check real-time SKU availability, gate storefront deployments on inventory shortages, push sales orders, and query catalog products directly from GitHub Actions workflows.

- **Integration Guide:** [https://dockvanta.com/integrations/github-actions/](https://dockvanta.com/integrations/github-actions/)
- **Developer Docs:** [https://dockvanta.com/developers/](https://dockvanta.com/developers/)
- **Support:** [support@dockvanta.com](mailto:support@dockvanta.com)
- **Privacy Policy:** [https://dockvanta.com/privacy/](https://dockvanta.com/privacy/)
- **Terms of Service:** [https://dockvanta.com/terms/](https://dockvanta.com/terms/)

## Features

- **Zero runtime dependencies** (`node20`, bundled in `dist/`)
- **Automatic SKU chunking** (`<= 50` SKUs per `/api/v1/availability` request)
- **Storefront CI/deploy gate** via `fail-on-short: 'true'` and `min-qty`
- **Automatic `429` rate-limit retries** honoring `Retry-After` with exponential backoff
- **Secret masking** (`::add-mask::`) for `api-key`

## Quick Start — Storefront Deploy Gate

Block a storefront deploy if featured SKUs are out of stock or unknown in DockVanta:

```yaml
name: Verify Featured Inventory Before Deploy
on:
  workflow_dispatch:
  push:
    branches: [main]

jobs:
  stock-gate:
    runs-on: ubuntu-latest
    steps:
      - name: Check featured SKU availability in DockVanta
        id: stock
        uses: dockvanta/warehouse-sync-action@v1
        with:
          action: check-availability
          api-key: ${{ secrets.DOCKVANTA_API_KEY }}
          skus: |
            SKU-1001
            SKU-1002
            SKU-1003
          min-qty: '5'
          fail-on-short: 'true'

      - name: Inspect availability output
        run: echo "Shortages=${{ steps.stock.outputs.has-shortages }}"
```

## Supported Actions

| `action` | Endpoint | Description |
| --- | --- | --- |
| `me` | `GET /api/v1/me` | Verify API key, tenant identity, scopes, and authorized warehouses. |
| `check-availability` | `GET /api/v1/availability?skus=...` | Check stock for 1 or more SKUs (auto-chunks >50 SKUs) with optional `fail-on-short` gate. |
| `push-order` | `POST /api/v1/orders` | Create a DockVanta sale order from an `order-json` payload. |
| `list-products` | `GET /api/v1/products` | List catalog products with optional `search`, `status`, `limit`, and `page`. |

### Additional Examples

#### Test Connection (`me`)

```yaml
- uses: dockvanta/warehouse-sync-action@v1
  with:
    action: me
    api-key: ${{ secrets.DOCKVANTA_API_KEY }}
```

#### Push an Order (`push-order`)

```yaml
- id: push
  uses: dockvanta/warehouse-sync-action@v1
  with:
    action: push-order
    api-key: ${{ secrets.DOCKVANTA_API_KEY }}
    order-json: |
      {
        "customerId": "cust_123",
        "warehouseId": "wh_main",
        "orderNumber": "WEB-10042",
        "lines": [
          {
            "productId": "prod_1",
            "productUomId": "uom_ea",
            "orderedQuantity": 2
          }
        ]
      }
```

#### List Products (`list-products`)

```yaml
- id: products
  uses: dockvanta/warehouse-sync-action@v1
  with:
    action: list-products
    api-key: ${{ secrets.DOCKVANTA_API_KEY }}
    status: active
    limit: '50'
    page: '1'
```

## Inputs

| Input | Required | Default | Description |
| --- | --- | --- | --- |
| `action` | Yes | — | `me`, `check-availability`, `push-order`, or `list-products` |
| `api-key` | Yes | — | DockVanta API key (`dvk_...`), sent as `X-Dockvanta-Api-Key` |
| `base-url` | No | `https://api.dockvanta.com` | DockVanta API origin |
| `skus` | No | — | Comma, space, or newline-separated SKUs (`check-availability`) |
| `min-qty` | No | `1` | Minimum available quantity required per SKU |
| `fail-on-short` | No | `false` | Fail step when any SKU is unknown or below `min-qty` |
| `order-json` | No | — | JSON payload for `push-order` |
| `search` | No | — | Search string for `list-products` |
| `status` | No | — | Status filter for `list-products` |
| `limit` | No | — | Page size (`1`–`200`) for `list-products` |
| `page` | No | — | 1-based page number (`>= 1`) for `list-products` |
| `max-retries` | No | `3` | Automatic retries on HTTP `429` |
| `timeout-ms` | No | `30000` | Per-request timeout in milliseconds |

## Outputs

| Output | Description |
| --- | --- |
| `result` | Raw JSON response from the DockVanta API |
| `short-skus` | Comma-separated list of unknown or short SKUs (`check-availability`) |
| `has-shortages` | `'true'` or `'false'` (`check-availability`) |
| `total-count` | Total count from `X-Total-Count` (`list-products`) |
| `order-id` | Created DockVanta order ID (`push-order`) |
| `order-number` | Created DockVanta order number (`push-order`) |

## License

MIT — see [LICENSE](LICENSE).
