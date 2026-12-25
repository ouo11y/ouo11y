// The demo shop's only script. The tests pass the intake and extra init options in the query of the
// first page (?host=...&rum={...}); they are kept for the next pages of the tab.
import { datadogLogs } from "@datadog/browser-logs";
import { datadogRum } from "@datadog/browser-rum";

const q = new URLSearchParams(location.search);
if (q.has("host")) {
  sessionStorage.setItem("harness", JSON.stringify({ host: q.get("host"), rum: JSON.parse(q.get("rum") ?? "{}"), direct: q.has("direct") }));
  history.replaceState(null, "", location.pathname);
}
const harness = JSON.parse(sessionStorage.getItem("harness"));

const common = {
  clientToken: "pub00000000000000000000000000000000",
  site: "datadoghq.com",
  service: "teashop-web",
  env: "test",
  version: "1.2.0",
  // The two forms of the option: the string (?ddforward=) and the function (the intake's own path).
  proxy: harness.direct ? ({ path, parameters }) => `${harness.host}${path}?${parameters}` : harness.host,
  sessionSampleRate: 100,
  telemetrySampleRate: 100,
};
datadogRum.init({
  ...common,
  applicationId: "00000000-0000-4000-8000-000000000000",
  sessionReplaySampleRate: 100,
  trackUserInteractions: true,
  trackResources: true,
  trackLongTasks: true,
  allowedTracingUrls: [{ match: (url) => url.includes("/api/"), propagatorTypes: ["tracecontext", "datadog"] }],
  traceSampleRate: 100,
  ...harness.rum,
});
datadogLogs.init({ ...common, forwardErrorsToLogs: true, forwardConsoleLogs: ["warn", "error"] });
window.datadogRum = datadogRum;

const on = (id, fn) => document.getElementById(id)?.addEventListener("click", fn);

on("add", () => {
  datadogRum.addAction("product_added", { sku: "TEA-001", price: 12.5, quantity: 2, gift: false, tags: ["tea", "green"], shipping: { method: "standard" } });
  document.getElementById("cart").textContent = "Cart (2)";
});
on("sale", () => {
  history.pushState(null, "", "/sale?utm_source=newsletter#top");
  document.getElementById("title").textContent = "Sale";
  datadogRum.addAction("sale_opened", { discount_percent: 20 });
});
on("grow", () => {
  const list = document.getElementById("list");
  for (let i = 0; i < 20; i++) list.append(Object.assign(document.createElement("li"), { className: "product", textContent: `Tea number ${i}` }));
});
on("logs", () => {
  console.warn("stock is low");
  console.error("stock service answered late");
  datadogLogs.logger.info("stock checked", { sku: "TEA-001", left: 3 });
});
on("fetch", async () => {
  await fetch("/api/stock?sku=TEA-001");
  await fetch("/api/stock?status=500");
  const x = new XMLHttpRequest();
  x.open("POST", "/api/stock");
  x.send("{}");
});
on("busy", () => {
  const end = performance.now() + 300;
  while (performance.now() < end);
  datadogRum.addTiming("list_sorted");
  datadogRum.startDurationVital("sort");
  datadogRum.stopDurationVital("sort", { context: { items: 20 } });
  datadogRum.addFeatureFlagEvaluation("new-checkout", true);
});
on("login", () => datadogRum.setUser({ id: "user-1001", name: "Ada Example", email: "ada@example.com", plan: "gold" }));
on("logout", () => datadogRum.stopSession());
on("throw", () => {
  throw new TypeError("price is not a number");
});
on("reject", () => {
  Promise.reject(new RangeError("quantity out of range"));
});
on("handled", () => {
  try {
    JSON.parse("{not json");
  } catch (cause) {
    datadogRum.addError(new Error("cart could not be read", { cause }), { cart_id: "cart-42" });
  }
});
on("order", () => datadogRum.addAction("order_placed", { order_id: "order-7", total: 25, currency: "EUR" }));
document.getElementById("form")?.addEventListener("submit", (e) => e.preventDefault());
