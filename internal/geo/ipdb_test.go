package geo

import (
	"context"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"sync"
	"testing"
)

type memState struct {
	mu sync.Mutex
	v  map[string]string
}

func (m *memState) GetState(_ context.Context, _, name string) (string, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.v[name], nil
}

func (m *memState) SetState(_ context.Context, _, name, value string, _ int64) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.v[name] = value
	return nil
}

func TestPlaceWithoutDatabase(t *testing.T) {
	var none *Resolver
	if p := none.Place(netip.MustParseAddr("8.8.8.8"), "Africa/Lagos"); p.CountryCode != "NG" || p.City != "Lagos" {
		t.Fatalf("a nil resolver answered %+v", p)
	}
	r := NewResolver(t.TempDir(), &memState{v: map[string]string{}}, slog.New(slog.NewTextHandler(io.Discard, nil)))
	if p := r.Place(netip.MustParseAddr("8.8.8.8"), "Europe/Berlin"); p.CountryCode != "DE" {
		t.Fatalf("without a database: %+v", p)
	}
	if CountryName("XK") == "" || CountryName("US") != "United States" {
		t.Fatal("a country an IP database can name has no name here")
	}
}

func TestSyncFollowsTheSetting(t *testing.T) {
	asked := 0
	src := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		asked++
		http.NotFound(w, nil)
	}))
	defer src.Close()
	state := &memState{v: map[string]string{}}
	r := NewResolver(t.TempDir(), state, slog.New(slog.NewTextHandler(io.Discard, nil)))
	r.Source = src.URL + "/dbip-%s-lite-%s.mmdb.gz"
	ctx := context.Background()

	r.Sync(ctx)
	if asked != 0 || r.Status().Level != LevelOff {
		t.Fatalf("off, yet it asked %d times: %+v", asked, r.Status())
	}
	if err := r.SetLevel(ctx, "planet"); err == nil {
		t.Fatal("an unknown level was taken")
	}
	if err := r.SetLevel(ctx, LevelCountry); err != nil {
		t.Fatal(err)
	}
	if !r.Status().Downloading {
		t.Fatal("turned on, the status does not say a download is on its way")
	}
	r.Sync(ctx)
	// This month's file and last month's, both missing.
	st := r.Status()
	if asked != 2 || st.Level != LevelCountry || st.Loaded != LevelOff || st.Error == "" || st.Downloading {
		t.Fatalf("after a failed download (%d requests): %+v", asked, st)
	}
	// A failure is not retried at once.
	r.Sync(ctx)
	if asked != 2 {
		t.Fatalf("retried after %d requests", asked)
	}
	// A visitor is still placed, by time zone.
	if p := r.Place(netip.MustParseAddr("8.8.8.8"), "Asia/Tokyo"); p.CountryCode != "JP" {
		t.Fatalf("with a failed download: %+v", p)
	}
	if err := r.SetLevel(ctx, LevelOff); err != nil {
		t.Fatal(err)
	}
	r.Sync(ctx)
	if st := r.Status(); st.Level != LevelOff || st.Error != "" {
		t.Fatalf("turned off: %+v", st)
	}
}
