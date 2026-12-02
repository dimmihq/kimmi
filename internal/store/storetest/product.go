package storetest

import (
	"errors"
	"testing"

	"github.com/dimmihq/kimmi/internal/store"
)

func track(ts int64, name, props string, value float64) store.Event {
	return store.Event{Ts: ts, Kind: store.KindTrack, Path: "/", Name: name, Props: props, Value: value}
}

func testServerEvents(t *testing.T, s store.Store) {
	org, _ := seedOrg(t, s)
	p := seedProject(t, s, org.ID, "shop")
	q := window(p, base, base+day)

	// A visit in the browser, then its payment from the backend.
	apply(t, s, hit(p, "v1", "ann", base+hour, pageEv(0, "/checkout")))
	got, err := s.LatestVisit(ctx, p.ID, "a:ann", base)
	must(t, err)
	eq(t, "latest visit", got, "v1")
	got, err = s.LatestVisit(ctx, p.ID, "a:ann", base+2*hour)
	must(t, err)
	eq(t, "latest visit after it went quiet", got, "")
	paid := hit(p, "v1", "ann", base+hour+minute, track(0, "paid", `{"plan":"pro"}`, 49))
	paid.Device = store.DeviceServer
	apply(t, s, paid)

	// A renewal with nobody on the site: a visit of its own, kept out of traffic.
	renewal := store.Hit{OrgID: p.OrgID, ProjectID: p.ID, VisitID: "srv1", VisitorKey: "u:user-9", StartedAt: base + 3*hour, At: base + 3*hour,
		Device: store.DeviceServer, Events: []store.Event{track(base+3*hour, "paid", `{"plan":"team"}`, 99), track(base+3*hour, "paid", `{"plan":"pro"}`, 49)}}
	apply(t, s, renewal)

	tr := traffic(t, s, q)
	eq(t, "visits", tr.Totals.Visits, 1)
	eq(t, "visitors", tr.Totals.Visitors, 1)
	eq(t, "devices", len(tr.Devices), 1)
	filtered := q
	filtered.Filter.Entry = "/checkout"
	eq(t, "visits read from rows", traffic(t, s, filtered).Totals.Visits, 1)

	names, err := s.EventNames(ctx, q)
	must(t, err)
	eq(t, "event names", len(names), 1)
	eq(t, "paid count", names[0].Count, 3)
	eq(t, "paid visits", names[0].Visits, 2)
	eq(t, "paid value", names[0].Value, 197.0)

	d, err := s.EventDetail(ctx, q, "paid", "plan")
	must(t, err)
	eq(t, "detail count", d.Count, 3)
	eq(t, "detail visits", d.Visits, 2)
	eq(t, "detail value", d.Value, 197.0)
	eq(t, "detail days", len(d.Days), 1)
	eq(t, "detail day count", d.Days[0].Count, 3)
	eq(t, "detail props", len(d.Props), 1)
	eq(t, "detail values", len(d.Values), 2)
	eq(t, "top value", d.Values[0].Value, "pro")
	eq(t, "top value count", d.Values[0].Count, 2)
	eq(t, "top value visits", d.Values[0].Visits, 2)
	eq(t, "top value sum", d.Values[0].Sum, 98.0)
	none, err := s.EventDetail(ctx, q, "paid", "missing")
	must(t, err)
	eq(t, "values of a property nobody sent", none.Values[0].Value, "(none)")

	var visits []store.ExportVisit
	must(t, s.ExportVisits(ctx, p.ID, base, base+day, func(v store.ExportVisit) error { visits = append(visits, v); return nil }))
	eq(t, "exported visits", len(visits), 2)
	eq(t, "first exported visit", visits[0].ID, "v1")
	var events []store.ExportEvent
	must(t, s.ExportEvents(ctx, p.ID, base, base+day, func(e store.ExportEvent) error { events = append(events, e); return nil }))
	eq(t, "exported events", len(events), 4)
	eq(t, "first exported event", events[0].Kind, store.KindPage)
	eq(t, "its visitor", events[0].VisitorKey, "a:ann")

	// Someone the site identified is found by that id.
	must(t, s.ApplyFlush(ctx, []store.IngestBlock{func() store.IngestBlock {
		b := batch(p, "sess1", "anon-7", 0, base+hour)
		b.ExternalID = "user-7"
		return b
	}()}, base+hour))
	key, err := s.VisitorKeyOf(ctx, p.ID, "user-7")
	must(t, err)
	eq(t, "visitor key", key, "a:anon-7")
	key, err = s.VisitorKeyOf(ctx, p.ID, "nobody")
	must(t, err)
	eq(t, "unknown visitor key", key, "")
}

func testSourceMaps(t *testing.T, s store.Store) {
	org, _ := seedOrg(t, s)
	p := seedProject(t, s, org.ID, "shop")
	m := store.SourceMap{ID: store.NewID(), OrgID: org.ID, ProjectID: p.ID, Release: "v1", Name: "assets/app.js", SizeBytes: 3, CreatedAt: base}
	must(t, s.PutSourceMap(ctx, m, []byte("one")))
	// The same file of the same release replaces the map.
	again := m
	again.ID, again.SizeBytes, again.CreatedAt = store.NewID(), 5, base+1
	must(t, s.PutSourceMap(ctx, again, []byte("two")))
	other := store.SourceMap{ID: store.NewID(), OrgID: org.ID, ProjectID: p.ID, Release: "v2", Name: "assets/app.js", SizeBytes: 3, CreatedAt: base + 2}
	must(t, s.PutSourceMap(ctx, other, []byte("v2!")))
	must(t, s.PutSourceMap(ctx, store.SourceMap{ID: store.NewID(), OrgID: org.ID, ProjectID: p.ID, Release: "v2", Name: "assets/vendor.js", CreatedAt: base + 3}, []byte("x")))

	list, err := s.ListSourceMaps(ctx, p.ID)
	must(t, err)
	eq(t, "maps", len(list), 3)
	found, err := s.FindSourceMaps(ctx, p.ID, "app.js")
	must(t, err)
	eq(t, "maps of app.js", len(found), 2)
	eq(t, "newest first", found[0].Release, "v2")
	eq(t, "replaced size", found[1].SizeBytes, int64(5))
	data, err := s.SourceMapData(ctx, p.ID, found[1].ID)
	must(t, err)
	eq(t, "replaced data", string(data), "two")

	must(t, s.DeleteSourceMap(ctx, p.ID, other.ID))
	if err := s.DeleteSourceMap(ctx, p.ID, other.ID); !errors.Is(err, store.ErrNotFound) {
		t.Fatalf("deleting a map twice: %v", err)
	}
	n, err := s.DeleteSourceMaps(ctx, p.ID, "v2")
	must(t, err)
	eq(t, "deleted with the release", n, 1)
	list, _ = s.ListSourceMaps(ctx, p.ID)
	eq(t, "maps left", len(list), 1)
}
