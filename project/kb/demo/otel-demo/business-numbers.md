# The shop's business numbers: where they live

> Where are the OTel Demo shop's orders, revenue, payments, emails and shipments in ouo's stores, and what trips a plugin that reads them?

Learned 2026-12-05 building the Astronomy Shop app's Overview and Flows (`examples/otel-demo/astronomy-shop-app`, `pkg/plugin/shop.go`) on env `beta-demo`, OTel Demo 3.1.0, after the load test with `paymentFailure` on.

## Where each number is

| Number | Store and query (project `demo`) |
|---|---|
| Orders placed | Loki, `{service_name="checkout"} \|= "order placed"`. The record carries `demo_order_id`, `demo_order_amount`, `demo_order_items_count`, `demo_shipping_amount`, `demo_shipping_tracking_id` (structured metadata) |
| Revenue | Loki, `{service_name="payment"} \|= "Transaction complete"` with `amount_currencyCode`, `amount_units_low`, `amount_nanos`, `cardType`, `loyalty_level`. Sum `unwrap amount_units_low | __error__=""` plus `unwrap amount_nanos | __error__=""` / 1e9 by currency (google.type.Money): shoppers pay in USD, CAD and others, so `demo_order_amount` cannot be summed across orders |
| Declined payments | Loki, payment records with `severity_text` error (one per decline under `paymentFailure`); the same count as `PaymentService/Charge` spans in error |
| Checkouts and failed checkouts | Mimir span metrics, `traces_spanmetrics_calls_total{service="checkout", span_name="oteldemo.CheckoutService/PlaceOrder"}` by `status_code` |
| Items added to carts, emails, shipments | Loki OTel events, `event_name` = `cart.add_item`, `email.confirmation_sent`, `shipping.tracking_id.created` |
| Product pages, latency | Mimir, `traces_spanmetrics_calls_total` / `traces_spanmetrics_latency_bucket{service="frontend", span_name="GET /api/products/[productId]/index"}`; buckets in seconds, powers of two from 0.002 (`le="1.024"` is "within 1.024 s", the closest bucket to 1 s) |
| Shop counters | Mimir, `demo_payment_transactions` (by `demo_payment_currency`), `demo_shipping_items_shipped`, `demo_notification_confirmations`, `demo_cart_add_item_latency_*` |
| What shoppers saw | Loki, RUM `event_name="exception"` with `exception_message`, `ouo_view_name`, `url_path`, `http_response_status_code` (the patched `utils/Request.ts`): "Your payment could not be processed…" on `/cart` → `/api/checkout` (422) |
| Feature flags on | flagd's OFREP bulk evaluation, `POST http://flagd:8016/ofrep/v1/evaluate/flags` with `{"context":{}}`: each flag's `key` and `variant` (`off` when off). flagd is on the shop's network: a Grafana on the ouo env's network alone does not reach it |

## Traps

- **Loki metric queries are summed per stream.** `quantile_over_time(0.75, … | unwrap browser_web_vital_value [R])` answers one value per stream; add `by (browser_web_vital_name)` to get one per vital. `sum by (…) (count_over_time(…))` is the shape for counts.
- **Mimir answers 429 "too many outstanding requests"** to a dozen instant queries at once (single binary, compose). Keep 3 in flight.
- **Mimir's `/ready` says "Ingester not ready"** like Loki's; `/prometheus/api/v1/status/buildinfo` answers 200 when queries do.
- **ouo-go's `QueryRange` returns lines oldest first** even with `backward` (backward only picks which lines when the limit cuts), and `QueryVector` returns labels without values: a reader that needs numbers asks Loki's `/loki/api/v1/query` itself.
- **Span metrics count the load generator's API-only users too.** Locust's HTTP users call `/api/checkout` without a browser, so checkouts (span metrics) outnumber RUM sessions that reached an order: compare business numbers with business numbers and sessions with sessions.
- **Two app sessions are not an SLO.** One crashed of two is 50 %: the app judges no SLO under 50 events ("Too few events").

Two traps the review of the plugin found:

- A paid order's email and tracking id land a moment after "order placed". Compared over the same range, the orders of the last seconds look unconfirmed; compare emails and tracking ids with the orders placed until a minute before the range's end.
- "Live now" means the 15 minutes before now, not before the range's end: query it at now whatever the page's range.
