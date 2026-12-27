package app

import (
	"context"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

// A map of one generated line: column 0 is src/cart.ts 2:2 (name
// "applyCoupon"), column 10 is src/cart.ts 3:4.
const cartMap = `{"version":3,"file":"app-4f2a.js","sources":["../src/cart.ts"],"names":["applyCoupon"],
"sourcesContent":["export function applyCoupon(code) {\n  if (!code) {\n    throw new Error('No coupon');\n  }\n}\n"],
"mappings":"AACEA,UACE"}`

func (c *client) raw(method, path, contentType, body string, want int) string {
	c.t.Helper()
	req, _ := http.NewRequest(method, c.base+path, strings.NewReader(body))
	req.Header.Set("Content-Type", contentType)
	if c.auth != "" {
		req.Header.Set("Authorization", "Bearer "+c.auth)
	}
	res, err := c.http.Do(req)
	if err != nil {
		c.t.Fatal(err)
	}
	defer res.Body.Close()
	data, _ := io.ReadAll(res.Body)
	if res.StatusCode != want {
		c.t.Fatalf("%s %s: status %d, want %d: %s", method, path, res.StatusCode, want, data)
	}
	return string(data)
}

// TestProduct covers what a backend and a release pipeline say to kimmi:
// events, flags, source maps, exports and the instance's IP database.
func TestProduct(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	a, err := New(ctx, testConfig(t), "test", "abc", quietLog())
	if err != nil {
		t.Fatal(err)
	}
	defer a.Close()
	srv := httptest.NewServer(a.Handler())
	defer srv.Close()

	owner := newClient(t, srv.URL)
	owner.do("POST", "/api/v1/auth/signup", obj{"name": "Ada", "email": "ada@acme.dev", "password": "correct horse", "orgName": "Acme"}, 201, nil)
	var proj struct{ ID, PublicKey string }
	owner.do("POST", "/api/v1/projects", obj{"name": "Shop", "origin": "https://shop.acme.dev", "platform": "script"}, 201, &proj)
	p := "/api/v1/projects/" + proj.ID

	var write, read struct{ Secret string }
	owner.do("POST", "/api/v1/tokens", obj{"name": "backend", "access": "write", "expiresInDays": nil}, 201, &write)
	owner.do("POST", "/api/v1/tokens", obj{"name": "reader", "access": "read", "expiresInDays": nil}, 201, &read)
	backend := &client{t: t, base: srv.URL, http: http.DefaultClient, auth: write.Secret}
	reader := &client{t: t, base: srv.URL, http: http.DefaultClient, auth: read.Secret}

	// Events are refused while the project does not count visits.
	backend.do("POST", p+"/events", obj{"name": "paid", "userId": "user-1"}, 403, nil)
	owner.do("PATCH", p+"/settings", obj{"analytics": obj{"enabled": true}, "flags": []obj{
		{"key": "staff", "enabled": true, "rollout": 100, "conditions": []obj{{"prop": "email", "op": "ends_with", "value": "@acme.dev"}}},
		{"key": "pricing", "enabled": true, "rollout": 100, "variants": []obj{{"key": "control", "weight": 50}, {"key": "annual", "weight": 50}}},
		{"key": "off", "enabled": false, "rollout": 100},
	}}, 200, nil)
	owner.do("PATCH", p+"/settings", obj{"flags": []obj{{"key": "Not A Key", "rollout": 100}}}, 400, nil)

	// A visit in the browser, then what the backend saw of the same person.
	now := time.Now().UnixMilli()
	postHit(t, srv.URL, "/i/v1/hit", proj.PublicKey, obj{"v": 1, "visitId": "visit-1", "anonymousId": "anon-1", "startedAt": now,
		"url": "https://shop.acme.dev/checkout", "events": []obj{{"t": now, "k": "page", "p": "/checkout", "l": "Checkout"}}}, 204)
	if err := a.Flusher.Flush(ctx); err != nil {
		t.Fatal(err)
	}
	var accepted struct{ Accepted int }
	backend.do("POST", p+"/events", obj{"events": []obj{
		{"name": "paid", "anonymousId": "anon-1", "props": obj{"plan": "pro", "value": 49}},
		{"name": "paid", "userId": "user-9", "props": obj{"plan": "team"}, "value": 99},
		{"name": "paid", "userId": "user-9", "props": obj{"plan": "team"}, "value": 99},
	}}, 202, &accepted)
	if accepted.Accepted != 3 {
		t.Fatalf("accepted %d events", accepted.Accepted)
	}
	backend.do("POST", p+"/events", obj{"name": "paid"}, 400, nil)
	reader.do("POST", p+"/events", obj{"name": "paid", "userId": "user-1"}, 403, nil)

	// The backend lists its users; the report counts them, browser or not.
	backend.do("POST", p+"/people", obj{"people": []obj{
		{"id": "ws_1:user-1", "signedUpAt": now, "traits": obj{"userId": "user-1", "workspaceName": "Acme"}},
		{"id": "ws_1:user-1", "signedUpAt": now, "traits": obj{"userId": "user-1", "workspaceName": "Acme"}},
		{"id": "ws_2:user-1", "signedUpAt": now, "traits": obj{"userId": "user-1", "workspaceName": "Bolt"}},
	}}, 202, &accepted)
	if accepted.Accepted != 2 {
		t.Fatalf("accepted %d people", accepted.Accepted)
	}
	backend.do("POST", p+"/people", obj{"people": []obj{}}, 400, nil)
	backend.do("POST", p+"/people", obj{"people": []obj{{"id": " "}}}, 400, nil)
	backend.do("POST", p+"/people", obj{"people": []obj{{"id": "x", "traits": []string{"no"}}}}, 400, nil)
	reader.do("POST", p+"/people", obj{"people": []obj{{"id": "x"}}}, 403, nil)
	var users struct {
		Total, Signups int
		Items          []struct {
			ID       string
			Accounts []string
		}
	}
	reader.do("GET", p+"/users?days=30", nil, 200, &users)
	if users.Total != 1 || users.Signups != 1 || len(users.Items[0].Accounts) != 2 {
		t.Fatalf("users = %+v", users)
	}
	backend.do("POST", p+"/visitors/erase", obj{"externalIdPrefix": "ws_1:"}, 200, nil)
	backend.do("POST", p+"/visitors/erase", obj{"query": "ws_2:user-1"}, 200, nil)
	reader.do("GET", p+"/users", nil, 200, &users)
	if users.Total != 0 {
		t.Fatalf("users after erasing = %+v", users)
	}

	var traffic struct {
		Totals struct{ Visits, Visitors int }
	}
	owner.do("GET", p+"/analytics?days=1", nil, 200, &traffic)
	if traffic.Totals.Visits != 1 || traffic.Totals.Visitors != 1 {
		t.Fatalf("backend events were counted as traffic: %+v", traffic.Totals)
	}
	var detail struct {
		Count, Visits int
		Value         float64
		Props         []string
		Values        []struct {
			Value string
			Count int
			Sum   float64
		}
	}
	owner.do("GET", p+"/event?name=paid&prop=plan&days=1", nil, 200, &detail)
	if detail.Count != 3 || detail.Visits != 2 || detail.Value != 247 {
		t.Fatalf("event detail: %+v", detail)
	}
	if len(detail.Values) != 2 || detail.Values[0].Value != "team" || detail.Values[0].Sum != 198 || detail.Values[1].Value != "pro" {
		t.Fatalf("event values: %+v", detail.Values)
	}

	// Exports: a header and one line per row.
	events := backend.raw("GET", p+"/export/events.csv?days=1", "", "", 200)
	if lines := strings.Split(strings.TrimSpace(events), "\n"); len(lines) != 5 || !strings.HasPrefix(lines[0], "time,kind,name,") {
		t.Fatalf("events export:\n%s", events)
	}
	if csv := backend.raw("GET", p+"/export/visits.csv?days=1", "", "", 200); !strings.Contains(csv, "visit-1,a:anon-1,") || !strings.Contains(csv, ",Server,") {
		t.Fatalf("visits export:\n%s", csv)
	}
	backend.raw("GET", p+"/export/passwords.csv", "", "", 404)

	// Flags: the browser and a backend get the same answer for one person.
	var browser, server struct{ Flags map[string]any }
	raw := newClient(t, srv.URL).raw("POST", "/i/v1/flags?key="+proj.PublicKey, "text/plain",
		`{"v":1,"anonymousId":"anon-1","id":"user-1","traits":{"email":"ada@acme.dev"}}`, 200)
	if !strings.Contains(raw, `"staff":true`) || !strings.Contains(raw, `"off":false`) {
		t.Fatalf("flags for the browser: %s", raw)
	}
	owner.do("POST", "/i/v1/flags?key="+proj.PublicKey, obj{"v": 1, "anonymousId": "anon-1", "id": "user-1", "traits": obj{"email": "ada@acme.dev"}}, 200, &browser)
	backend.do("POST", p+"/flags/evaluate", obj{"id": "user-1", "traits": obj{"email": "ada@acme.dev"}}, 200, &server)
	if browser.Flags["pricing"] != server.Flags["pricing"] || server.Flags["staff"] != true {
		t.Fatalf("browser got %v, backend got %v", browser.Flags, server.Flags)
	}
	backend.do("POST", p+"/flags/evaluate", obj{"id": "user-2", "traits": obj{"email": "bob@other.io"}}, 200, &server)
	if server.Flags["staff"] != false {
		t.Fatalf("a stranger got the staff flag: %v", server.Flags)
	}
	var cfg struct{ Flags bool }
	owner.do("GET", "/i/v1/config?key="+proj.PublicKey, nil, 200, &cfg)
	if !cfg.Flags {
		t.Fatal("the config does not tell the SDK the project has flags")
	}

	// Source maps: an error's stack reads as source once its build's map is in.
	backend.raw("POST", p+"/sourcemaps?release=v2&name=assets/app-4f2a.js", "application/json", "not a map", 400)
	reader.raw("POST", p+"/sourcemaps?release=v2&name=assets/app-4f2a.js", "application/json", cartMap, 403)
	backend.raw("POST", p+"/sourcemaps?release=v2&name=/assets/app-4f2a.js.map", "application/json", cartMap, 201)
	var maps []struct{ ID, Release, Name string }
	owner.do("GET", p+"/sourcemaps", nil, 200, &maps)
	if len(maps) != 1 || maps[0].Name != "assets/app-4f2a.js" || maps[0].Release != "v2" {
		t.Fatalf("source maps: %+v", maps)
	}
	postHit(t, srv.URL, "/i/v1/hit", proj.PublicKey, obj{"v": 1, "visitId": "visit-1", "anonymousId": "anon-1", "startedAt": now, "release": "v2",
		"url": "https://shop.acme.dev/checkout", "events": []obj{{"t": now + 1, "k": "error", "p": "/checkout", "l": "Error: No coupon",
			"d": obj{"source": "app-4f2a.js", "stack": "Error: No coupon\n    at t (https://shop.acme.dev/assets/app-4f2a.js:1:11)"}}}}, 204)
	if err := a.Flusher.Flush(ctx); err != nil {
		t.Fatal(err)
	}
	var groups []struct{ Fingerprint string }
	owner.do("GET", p+"/errors?days=1", nil, 200, &groups)
	if len(groups) != 1 {
		t.Fatalf("error groups: %+v", groups)
	}
	var group struct {
		Occurrences []struct {
			Frames []struct {
				Mapped     bool
				Source     string
				SourceLine int
				Code       []struct{ N int }
			}
		}
	}
	owner.do("GET", p+"/errors/"+groups[0].Fingerprint+"?days=1", nil, 200, &group)
	if f := group.Occurrences[0].Frames; len(f) != 1 || !f[0].Mapped || f[0].Source != "src/cart.ts" || f[0].SourceLine != 3 || len(f[0].Code) == 0 {
		t.Fatalf("frames: %+v", group.Occurrences[0].Frames)
	}
	var gone struct{ Deleted int }
	owner.do("DELETE", p+"/sourcemaps?release=v2", nil, 200, &gone)
	owner.do("GET", p+"/errors/"+groups[0].Fingerprint+"?days=1", nil, 200, &group)
	if gone.Deleted != 1 || group.Occurrences[0].Frames[0].Mapped {
		t.Fatalf("after deleting the maps: deleted %d, frames %+v", gone.Deleted, group.Occurrences[0].Frames)
	}

	// The IP database is off until someone turns it on, and only a known level is taken.
	var geo struct{ Level, Loaded string }
	owner.do("GET", "/api/v1/instance/geo", nil, 200, &geo)
	if geo.Level != "off" || geo.Loaded != "off" {
		t.Fatalf("geo starts as %+v", geo)
	}
	owner.do("PUT", "/api/v1/instance/geo", obj{"level": "planet"}, 400, nil)
	reader.do("PUT", "/api/v1/instance/geo", obj{"level": "country"}, 403, nil)
}
