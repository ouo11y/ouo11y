package plugin

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

// vectors answers instant queries: the first rule whose substring is in the query gives the
// result (a JSON array of {metric, value}); no rule, an empty vector. query_range answers
// streams.
type vectors struct {
	rules    [][2]string
	streams  string
	status   int
	inFlight atomic.Int32
	maxSeen  atomic.Int32
	at       sync.Map // query → the time it was asked at
}

func (v *vectors) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	n := v.inFlight.Add(1)
	defer v.inFlight.Add(-1)
	for {
		m := v.maxSeen.Load()
		if n <= m || v.maxSeen.CompareAndSwap(m, n) {
			break
		}
	}
	time.Sleep(5 * time.Millisecond)
	if v.status != 0 {
		w.WriteHeader(v.status)
		return
	}
	if strings.HasSuffix(r.URL.Path, "/query_range") {
		s := v.streams
		if s == "" {
			s = "[]"
		}
		fmt.Fprintf(w, `{"status":"success","data":{"resultType":"streams","result":%s}}`, s)
		return
	}
	q := r.URL.Query().Get("query")
	v.at.Store(q, r.URL.Query().Get("time"))
	res := "[]"
	for _, rule := range v.rules {
		if strings.Contains(q, rule[0]) {
			res = rule[1]
			break
		}
	}
	fmt.Fprintf(w, `{"status":"success","data":{"resultType":"vector","result":%s}}`, res)
}

func val(labels string, v float64) string {
	return fmt.Sprintf(`{"metric":%s,"value":[0,"%g"]}`, labels, v)
}

func TestShopNumbers(t *testing.T) {
	loki := &vectors{rules: [][2]string{
		{`|= "order placed" [86340s]`, "[" + val(`{}`, 1290) + "]"},
		{`|= "order placed"`, "[" + val(`{}`, 1296) + "]"},
		{`unwrap amount_nanos`, "[" + val(`{"amount_currencyCode":"USD"}`, 0.5) + "]"},
		{`unwrap amount_units_low`, "[" + val(`{"amount_currencyCode":"USD"}`, 3270214) + "," + val(`{"amount_currencyCode":"CAD"}`, 702135) + "]"},
		{`|= "Transaction complete"`, "[" + val(`{}`, 1296) + "]"},
		{`cart.add_item|email.confirmation_sent`, "[" + val(`{"event_name":"cart.add_item"}`, 4201) + "," + val(`{"event_name":"email.confirmation_sent"}`, 1290) + "," + val(`{"event_name":"shipping.tracking_id.created"}`, 1296) + "]"},
		{`severity_text=~`, "[" + val(`{"service_name":"payment"}`, 7) + "]"},
		{`event_name="exception"`, "[" + val(`{"service_name":"frontend-web","exception_type":"Error","exception_message":"Your payment could not be processed.","ouo_view_name":"/cart","url_path":"/api/checkout","http_response_status_code":"422"}`, 42) + "]"},
		{`quantile_over_time`, "[" + val(`{"browser_web_vital_name":"lcp"}`, 612) + "]"},
		{`browser_web_vital_rating="good"`, "[" + val(`{}`, 90) + "]"},
		{`browser_web_vital_name="lcp"`, "[" + val(`{}`, 100) + "]"},
	}}
	mimir := &vectors{rules: [][2]string{
		{`PlaceOrder"}[86400s]`, "[" + val(`{"status_code":"STATUS_CODE_UNSET"}`, 1298) + "," + val(`{"status_code":"STATUS_CODE_ERROR"}`, 254) + "]"},
		{`status_code!="STATUS_CODE_ERROR"}[604800s]`, "[" + val(`{}`, 98) + "]"},
		{`PlaceOrder"}[604800s]`, "[" + val(`{}`, 100) + "]"},
		{`status_code="STATUS_CODE_ERROR"}[86400s]`, "[" + val(`{"service":"payment"}`, 254) + "]"},
		{`histogram_quantile`, "[" + val(`{"service":"frontend","span_name":"POST /api/checkout"}`, 0.154) + "]"},
	}}
	flagd := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost || r.URL.Path != "/ofrep/v1/evaluate/flags" {
			http.NotFound(w, r)
			return
		}
		fmt.Fprint(w, `{"flags":[{"key":"paymentFailure","variant":"50%","value":0.5},{"key":"adFailure","variant":"off","value":false}]}`)
	}))
	defer flagd.Close()
	ls, ms := httptest.NewServer(loki), httptest.NewServer(mimir)
	defer ls.Close()
	defer ms.Close()

	a := New(Settings{LokiURL: ls.URL, MimirURL: ms.URL, FlagdURL: flagd.URL}, "", "")
	a.now = func() time.Time { return t0 }
	// The page's range ends an hour ago: live is still read at now.
	to := t0.Add(-time.Hour)
	status, _, body := call(t, a, "Viewer", fmt.Sprintf("/shop?from=%d&to=%d", to.Add(-24*time.Hour).UnixMilli(), to.UnixMilli()))
	if status != 200 {
		t.Fatalf("status %d: %s", status, body)
	}
	var s Shop
	if err := json.Unmarshal(body, &s); err != nil {
		t.Fatal(err)
	}
	if len(s.Errors) != 0 {
		t.Errorf("errors: %v", s.Errors)
	}
	check := func(name string, got, want float64) {
		t.Helper()
		if got != want {
			t.Errorf("%s = %v, want %v", name, got, want)
		}
	}
	check("orders settled", s.OrdersSettled, 1290)
	asked := func(c *vectors, sub string) (at string) {
		c.at.Range(func(q, v any) bool {
			if strings.Contains(q.(string), sub) {
				at = v.(string)
				return false
			}
			return true
		})
		return at
	}
	if got, want := asked(loki, `[15m]`), fmt.Sprint(t0.Unix()); got != want {
		t.Errorf("live asked at %s, want now %s", got, want)
	}
	if got, want := asked(loki, `|= "order placed" [86340s]`), fmt.Sprint(to.Add(-settle).Unix()); got != want {
		t.Errorf("settled orders asked at %s, want %s", got, want)
	}
	check("error logs payment", s.ErrorLogs["payment"], 7)
	check("orders", s.Orders, 1296)
	check("emails", s.Emails, 1290)
	check("revenue USD", s.Revenue["USD"], 3270214.5)
	check("checkouts", s.Checkouts, 1552)
	check("checkouts failed", s.CheckoutsFailed, 254)
	check("payments declined", s.PaymentsDeclined, 254)
	check("lcp p75", s.WebVitals["lcp"], 612)
	check("checkout SLI good", s.SLI["checkout"].Good, 98)
	check("checkout SLI total", s.SLI["checkout"].Total, 100)
	check("lcp SLI", s.SLI["lcp"].Good/s.SLI["lcp"].Total, 0.9)
	if len(s.Flags) != 1 || s.Flags[0].Key != "paymentFailure" {
		t.Errorf("flags = %v, want paymentFailure only", s.Flags)
	}
	if len(s.UserErrors) != 1 || s.UserErrors[0].View != "/cart" || s.UserErrors[0].Count != 42 {
		t.Errorf("user errors = %+v", s.UserErrors)
	}
	if len(s.Slowest) != 1 || s.Slowest[0].P95 != 154 {
		t.Errorf("slowest = %+v, want POST /api/checkout at 154 ms", s.Slowest)
	}
	if m := mimir.maxSeen.Load(); m > 3 {
		t.Errorf("%d Mimir queries in flight at once, want at most 3", m)
	}
}

func TestShopPartFails(t *testing.T) {
	ls := httptest.NewServer(&vectors{})
	ms := httptest.NewServer(&vectors{status: http.StatusTooManyRequests})
	defer ls.Close()
	defer ms.Close()
	a := New(Settings{LokiURL: ls.URL, MimirURL: ms.URL, FlagdURL: "http://127.0.0.1:1"}, "", "")
	status, _, body := call(t, a, "Viewer", "/shop")
	if status != 200 {
		t.Fatalf("status %d, want 200 with the failed parts named", status)
	}
	var s Shop
	_ = json.Unmarshal(body, &s)
	if s.Errors["backend"] != "Mimir could not be read" || s.Errors["flags"] != "flagd could not be read" {
		t.Errorf("errors = %v", s.Errors)
	}
	if strings.Contains(string(body), "127.0.0.1") || strings.Contains(string(body), "STATUS_CODE") {
		t.Errorf("an answer leaks a URL or a query: %s", body)
	}
}

func TestPaths(t *testing.T) {
	line := func(ns int64, labels string) string {
		return fmt.Sprintf(`{"stream":%s,"values":[["%d",""]]}`, labels, ns)
	}
	loki := &vectors{streams: "[" + strings.Join([]string{
		line(3, `{"session_id":"a","url_full":"http://localhost:8080/cart?x=1"}`),
		line(1, `{"session_id":"a","url_full":"http://localhost:8080/"}`),
		line(2, `{"session_id":"a","url_full":"http://localhost:8080/"}`),
		line(4, `{"session_id":"a","url_full":"http://localhost:8080/cart/checkout/o-1"}`),
		line(1, `{"session_id":"m","app_screen_name":"index"}`),
		line(2, `{"session_id":"m","app_screen_name":"cart"}`),
	}, ",") + "]"}
	ls := httptest.NewServer(loki)
	defer ls.Close()
	a := New(Settings{LokiURL: ls.URL}, "", "")
	_, _, body := call(t, a, "Viewer", "/paths")
	var p Paths
	if err := json.Unmarshal(body, &p); err != nil {
		t.Fatalf("%v: %s", err, body)
	}
	if got := strings.Join(p.Paths["a"], " "); got != "/ /cart /cart/checkout/o-1" {
		t.Errorf("web path = %q, want oldest first, repeats folded, no query", got)
	}
	if got := strings.Join(p.Paths["m"], " "); got != "index cart" {
		t.Errorf("app path = %q", got)
	}
}

func TestCheckHealth(t *testing.T) {
	ok := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {}))
	defer ok.Close()
	down := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { w.WriteHeader(http.StatusServiceUnavailable) }))
	defer down.Close()
	for _, c := range []struct {
		mimir, want string
	}{
		{ok.URL, "Loki, Tempo, Muninn and Mimir answer"},
		{down.URL, "Mimir answered 503"},
	} {
		a := New(Settings{LokiURL: ok.URL, TempoURL: ok.URL, MuninnURL: ok.URL, MimirURL: c.mimir}, "", "")
		res, err := a.CheckHealth(t.Context(), nil)
		if err != nil {
			t.Fatal(err)
		}
		if !strings.HasPrefix(res.Message, c.want) {
			t.Errorf("Mimir at %s: %q, want %q", c.mimir, res.Message, c.want)
		}
	}
}
