// The demo shop's only script. The tests pass the PostHog host and extra init options in the query
// of the first page (?host=...&opts={...}); they are kept for the next pages of the tab.
import posthog from "/posthog-js/module.js";

const q = new URLSearchParams(location.search);
if (q.has("host")) {
  sessionStorage.setItem("harness", JSON.stringify({ host: q.get("host"), opts: JSON.parse(q.get("opts") ?? "{}") }));
  history.replaceState(null, "", location.pathname);
}
const harness = JSON.parse(sessionStorage.getItem("harness"));

posthog.init("phc_goldenfixturetoken000000000000000000000000000", {
  api_host: harness.host,
  ui_host: "https://us.posthog.com",
  defaults: "2026-08-30",
  ...harness.opts,
});
window.posthog = posthog;

const on = (id, fn) => document.getElementById(id)?.addEventListener("click", fn);

on("add", () => {
  posthog.capture("product_added", { sku: "TEA-001", price: 12.5, quantity: 2, gift: false, tags: ["tea", "green"], shipping: { method: "standard" } });
  document.getElementById("cart").textContent = "Cart (2)";
});
on("sale", () => {
  history.pushState(null, "", "/sale?utm_source=newsletter#top");
  document.getElementById("title").textContent = "Sale";
  posthog.capture("sale_opened", { discount_percent: 20 });
});
on("grow", () => {
  const list = document.getElementById("list");
  for (let i = 0; i < 20; i++) list.append(Object.assign(document.createElement("li"), { className: "product", textContent: `Tea number ${i}` }));
});
on("logs", () => {
  console.log("stock loaded", { items: 20 });
  console.warn("stock is low");
  console.error("stock service answered late");
  posthog.captureLog({ body: "stock checked", level: "info", attributes: { sku: "TEA-001", left: 3 }, trace_id: "4bf92f3577b34da6a3ce929d0e0e4736", span_id: "00f067aa0ba902b7" });
});
on("fetch", async () => {
  await fetch("/api/stock?sku=TEA-001");
  await fetch("/api/stock?status=500");
});
on("login", () => posthog.identify("user-1001", { plan: "gold" }, { first_seen_page: "home" }));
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
    posthog.captureException(new Error("cart could not be read", { cause }), { cart_id: "cart-42" });
  }
});
on("order", () => posthog.capture("order_placed", { order_id: "order-7", total: 25, currency: "EUR" }));
document.getElementById("form")?.addEventListener("submit", (e) => e.preventDefault());
