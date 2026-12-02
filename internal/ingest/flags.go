package ingest

import (
	"encoding/json"
	"net/http"
	"time"

	"github.com/dimmihq/kimmi/internal/flags"
	"github.com/dimmihq/kimmi/internal/guard"
)

const maxFlagsBytes = 16 << 10

// flagsBody is what the SDK posts to /i/v1/flags.
type flagsBody struct {
	V           int            `json:"v"`
	AnonymousID string         `json:"anonymousId"`
	ID          string         `json:"id"`
	Traits      map[string]any `json:"traits"`
}

// flags answers which feature flags this visitor gets. The rules stay on
// the server: the browser learns its own answers and nothing about who
// else gets what. Nothing is stored.
func (h *Handler) flags(w http.ResponseWriter, r *http.Request) {
	h.Stats.request(time.Now())
	cors(w)
	p, ok := h.Cache.Lookup(r.URL.Query().Get("key"))
	if !ok || !p.Allows(r.Header.Get("Origin")) {
		h.reject(w, http.StatusForbidden)
		return
	}
	if ok, wait := h.Limit.Allow(p.ID + " " + h.Proxies.LimitKey(r)); !ok {
		w.Header().Set("Retry-After", guard.RetryAfter(wait))
		h.reject(w, http.StatusTooManyRequests)
		return
	}
	body, status := readSmall(w, r, maxFlagsBytes)
	if status != 0 {
		h.reject(w, status)
		return
	}
	var in flagsBody
	if err := json.Unmarshal(body, &in); err != nil || in.V != 1 || len(in.ID) > 200 || len(in.AnonymousID) > 128 {
		h.reject(w, http.StatusBadRequest)
		return
	}
	// A person is named by what the site called them, else by their
	// browser; a browser that keeps nothing by the day's cookieless hash,
	// so a partial rollout holds for the day at least.
	id := in.ID
	if id == "" {
		id = in.AnonymousID
	}
	if id == "" && len(p.Settings.Flags) > 0 {
		if key, _, err := h.visitorKey(r, p, "", time.Now()); err == nil {
			id = key
		}
	}
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	_ = json.NewEncoder(w).Encode(map[string]any{"flags": flags.Evaluate(p.Settings.Flags, id, in.Traits)})
}
