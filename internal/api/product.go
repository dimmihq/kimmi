package api

import (
	"encoding/csv"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/dimmihq/kimmi/internal/flags"
	"github.com/dimmihq/kimmi/internal/store"
	"github.com/dimmihq/kimmi/internal/symbolicate"
)

func (a *API) productRoutes(m *http.ServeMux, p string) {
	m.HandleFunc("POST "+p+"/events", a.project(store.RoleMember, a.trackEvents))
	m.HandleFunc("POST "+p+"/people", a.project(store.RoleMember, a.putPeople))
	m.HandleFunc("GET "+p+"/users", a.project(store.RoleViewer, a.users))
	m.HandleFunc("GET "+p+"/event", a.project(store.RoleViewer, a.eventDetail))
	m.HandleFunc("GET "+p+"/export/{file}", a.project(store.RoleMember, a.export))

	m.HandleFunc("GET "+p+"/sourcemaps", a.project(store.RoleViewer, a.listSourceMaps))
	m.HandleFunc("POST "+p+"/sourcemaps", a.project(store.RoleMember, a.putSourceMap))
	m.HandleFunc("DELETE "+p+"/sourcemaps", a.project(store.RoleAdmin, a.deleteSourceMaps))
	m.HandleFunc("DELETE "+p+"/sourcemaps/{sid}", a.project(store.RoleAdmin, a.deleteSourceMap))

	m.HandleFunc("POST "+p+"/flags/evaluate", a.project(store.RoleViewer, a.evaluateFlags))
}

// Events from a backend.

// maxServerEvents is the most events one request may carry.
const maxServerEvents = 500

// visitGap is how long after a visit's last sign of life a backend event
// still belongs to it.
const visitGap = 30 * time.Minute

type serverEvent struct {
	Name        string          `json:"name"`
	UserID      string          `json:"userId"`
	AnonymousID string          `json:"anonymousId"`
	VisitID     string          `json:"visitId"`
	Props       json.RawMessage `json:"props"`
	Value       *float64        `json:"value"`
	Timestamp   int64           `json:"timestamp"`
	Path        string          `json:"path"`
}

func clip(s string, n int) string {
	if len(s) <= n {
		return s
	}
	return strings.ToValidUTF8(s[:n], "")
}

// trackEvents stores events a backend observed: a payment, a finished
// import, a renewal. Each names its person the way the site does
// (identify's id, or the browser's anonymous or visit id) and joins the
// visit that person is in; with no visit under way it is kept apart from
// the traffic numbers.
func (a *API) trackEvents(w http.ResponseWriter, r *http.Request, _ *principal, proj store.Project) {
	var in struct {
		serverEvent
		Events []serverEvent `json:"events"`
	}
	if err := decode(r, &in); err != nil {
		a.fail(w, r, err)
		return
	}
	events := in.Events
	if len(events) == 0 && in.Name != "" {
		events = []serverEvent{in.serverEvent}
	}
	if len(events) == 0 || len(events) > maxServerEvents {
		a.fail(w, r, invalid("Send 1 to 500 events", map[string]string{"events": "1 to 500 events"}))
		return
	}
	s := projectSettings(proj)
	if !s.Analytics.Enabled {
		a.fail(w, r, forbidden("Analytics is off for this project"))
		return
	}
	now := time.Now()
	funnels := make([]store.Funnel, 0, len(s.Analytics.Funnels))
	for _, f := range s.Analytics.Funnels {
		steps := make([]store.Step, len(f.Steps))
		for i, st := range f.Steps {
			steps[i] = step(st)
		}
		funnels = append(funnels, store.Funnel{ID: f.ID, Steps: steps})
	}
	ctx := r.Context()
	keys, visits := map[string]string{}, map[string]string{}
	hits := map[string]*store.Hit{}
	var order []*store.Hit
	for i, e := range events {
		at := "events." + strconv.Itoa(i)
		e.Name = strings.TrimSpace(e.Name)
		if e.Name == "" || len(e.Name) > 200 {
			a.fail(w, r, invalid("Every event needs a name of at most 200 characters", map[string]string{at + ".name": "Required, at most 200 characters"}))
			return
		}
		if len(e.UserID) > 200 || len(e.AnonymousID) > 128 || len(e.VisitID) > 64 {
			a.fail(w, r, invalid("An id is too long", map[string]string{at: "userId at most 200, anonymousId 128, visitId 64 characters"}))
			return
		}
		var key string
		switch {
		case e.AnonymousID != "":
			key = "a:" + e.AnonymousID
		case e.UserID != "":
			var ok bool
			if key, ok = keys[e.UserID]; !ok {
				found, err := a.Store.VisitorKeyOf(ctx, proj.ID, e.UserID)
				if err != nil {
					a.fail(w, r, err)
					return
				}
				if key = found; key == "" {
					key = "u:" + e.UserID
				}
				keys[e.UserID] = key
			}
		case e.VisitID != "":
			key = "s:" + e.VisitID
		default:
			a.fail(w, r, invalid("Every event needs a userId, an anonymousId or a visitId", map[string]string{at + ".userId": "Say who did this"}))
			return
		}
		visit := e.VisitID
		if visit == "" {
			var ok bool
			if visit, ok = visits[key]; !ok {
				found, err := a.Store.LatestVisit(ctx, proj.ID, key, now.Add(-visitGap).UnixMilli())
				if err != nil {
					a.fail(w, r, err)
					return
				}
				if visit = found; visit == "" {
					visit = store.NewID()
				}
				visits[key] = visit
			}
		}
		h := hits[visit]
		if h == nil {
			h = &store.Hit{OrgID: proj.OrgID, ProjectID: proj.ID, VisitID: visit, VisitorKey: key, StartedAt: now.UnixMilli(), At: now.UnixMilli(),
				DayOffsetMs: dayOffset(proj.Timezone), Device: store.DeviceServer, Funnels: funnels}
			hits[visit] = h
			order = append(order, h)
		}
		ev := store.Event{Ts: e.Timestamp, Kind: store.KindTrack, Name: e.Name, Path: clip(e.Path, 300)}
		if ev.Ts < now.UnixMilli()-store.DayMs || ev.Ts > now.UnixMilli()+60_000 {
			ev.Ts = now.UnixMilli()
		}
		if ev.Path == "" {
			ev.Path = "/"
		}
		if p := e.Props; len(p) > 2 {
			var obj map[string]any
			if len(p) > 4096 || json.Unmarshal(p, &obj) != nil {
				a.fail(w, r, invalid("props must be a JSON object of at most 4 KB", map[string]string{at + ".props": "A JSON object of at most 4 KB"}))
				return
			}
			ev.Props = string(p)
			for _, k := range []string{"value", "revenue"} {
				if n, ok := obj[k].(float64); ok && e.Value == nil {
					e.Value = &n
				}
			}
		}
		if e.Value != nil {
			ev.Value = *e.Value
		}
		h.Events = append(h.Events, ev)
	}
	list := make([]store.Hit, len(order))
	for i, h := range order {
		list[i] = *h
	}
	if err := a.Store.ApplyHits(ctx, list); err != nil {
		a.fail(w, r, err)
		return
	}
	writeJSON(w, http.StatusAccepted, map[string]int{"accepted": len(events)})
}

func (a *API) eventDetail(w http.ResponseWriter, r *http.Request, _ *principal, proj store.Project) {
	name := r.URL.Query().Get("name")
	if name == "" {
		a.fail(w, r, invalid("Choose an event", map[string]string{"name": "Required"}))
		return
	}
	v, err := a.Store.EventDetail(r.Context(), analyticsQuery(r, proj), name, r.URL.Query().Get("prop"))
	answer(a, w, r, v, err)
}

// Exports.

// cell keeps a spreadsheet from running a value as a formula.
func cell(s string) string {
	if s != "" && strings.ContainsRune("=+-@\t\r", rune(s[0])) {
		return "'" + s
	}
	return s
}

func stamp(ms int64) string {
	if ms == 0 {
		return ""
	}
	return time.UnixMilli(ms).UTC().Format(time.RFC3339)
}

func deref(s *string) string {
	if s == nil {
		return ""
	}
	return *s
}

// export streams visits.csv, events.csv or visitors.csv. ?days= is the
// window (7 by default, at most 730); visitors are everyone.
func (a *API) export(w http.ResponseWriter, r *http.Request, _ *principal, proj store.Project) {
	file := r.PathValue("file")
	if file != "visits.csv" && file != "events.csv" && file != "visitors.csv" {
		a.fail(w, r, errNotFound)
		return
	}
	now := time.Now()
	start, _ := today(proj.Timezone, now)
	from, to := start-int64(intParam(r, "days", 7, 1, 730)-1)*store.DayMs, now.UnixMilli()+1
	w.Header().Set("Content-Type", "text/csv; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("Content-Disposition", `attachment; filename="kimmi-`+proj.Slug+"-"+strings.TrimSuffix(file, ".csv")+"-"+now.UTC().Format(time.DateOnly)+`.csv"`)
	out := csv.NewWriter(w)
	row := func(cells ...string) error {
		for i := range cells {
			cells[i] = cell(cells[i])
		}
		return out.Write(cells)
	}
	var err error
	switch file {
	case "visits.csv":
		_ = out.Write([]string{"visit_id", "visitor", "started_at", "last_at", "engaged_ms", "pageviews", "actions", "entry_path", "exit_path",
			"referrer", "channel", "utm_source", "utm_medium", "utm_campaign", "country", "device", "browser", "os", "language", "release", "returning"})
		err = a.Store.ExportVisits(r.Context(), proj.ID, from, to, func(v store.ExportVisit) error {
			return row(v.ID, v.VisitorKey, stamp(v.StartedAt), stamp(v.LastAt), strconv.FormatInt(v.EngagedMs, 10), strconv.Itoa(v.Pageviews),
				strconv.Itoa(v.Actions), v.EntryPath, v.ExitPath, v.Referrer, v.Channel, v.UTMSource, v.UTMMedium, v.UTMCampaign,
				v.CountryCode, v.Device, v.Browser, v.OS, v.Language, v.Release, strconv.FormatBool(v.Returning))
		})
	case "events.csv":
		_ = out.Write([]string{"time", "kind", "name", "path", "label", "value", "props", "visit_id", "visitor", "country", "device", "browser",
			"os", "referrer", "channel", "release"})
		err = a.Store.ExportEvents(r.Context(), proj.ID, from, to, func(e store.ExportEvent) error {
			return row(stamp(e.Ts), e.Kind, e.Name, e.Path, e.Label, strconv.FormatFloat(e.Value, 'f', -1, 64), e.Props, e.VisitID, e.VisitorKey,
				e.CountryCode, e.Device, e.Browser, e.OS, e.Referrer, e.Channel, e.Release)
		})
	case "visitors.csv":
		_ = out.Write([]string{"visitor_id", "external_id", "name", "email", "anonymous_id", "country", "city", "device", "browser", "os",
			"first_seen", "last_seen", "sessions"})
		for page := 0; err == nil; page++ {
			var res store.VisitorPage
			res, err = a.Store.ListVisitors(r.Context(), store.VisitorQuery{ProjectID: proj.ID, Sort: "firstSeen", Page: page, Limit: 100})
			for _, v := range res.Items {
				if err == nil {
					err = row(v.ID, deref(v.ExternalID), deref(v.Name), deref(v.Email), v.AnonymousID, v.Country, v.City, v.Device, v.Browser, v.OS,
						stamp(v.FirstSeen), stamp(v.LastSeen), strconv.Itoa(v.Sessions))
				}
			}
			if len(res.Items) < 100 {
				break
			}
		}
	}
	out.Flush()
	if err != nil {
		// The headers are sent: all that is left is to say so in the log.
		a.Log.Error("export", "file", file, "project", proj.ID, "err", err)
	}
}

// Source maps.

func (a *API) listSourceMaps(w http.ResponseWriter, r *http.Request, _ *principal, proj store.Project) {
	v, err := a.Store.ListSourceMaps(r.Context(), proj.ID)
	answer(a, w, r, v, err)
}

// putSourceMap stores the body as the source map of ?name= (the path of
// the JavaScript file, as stack traces show it) for ?release=.
func (a *API) putSourceMap(w http.ResponseWriter, r *http.Request, _ *principal, proj store.Project) {
	q := r.URL.Query()
	name := strings.TrimPrefix(strings.TrimSuffix(strings.TrimSpace(q.Get("name")), ".map"), "/")
	release := strings.TrimSpace(q.Get("release"))
	if name == "" || len(name) > 300 || len(release) > 100 {
		a.fail(w, r, invalid("Name the JavaScript file this map belongs to", map[string]string{"name": "Required: the file's path, like assets/app-4f2a.js"}))
		return
	}
	raw, err := io.ReadAll(http.MaxBytesReader(w, r.Body, symbolicate.MaxMapBytes))
	var tooBig *http.MaxBytesError
	if errors.As(err, &tooBig) {
		a.fail(w, r, &apiError{status: http.StatusRequestEntityTooLarge, code: "too_large", msg: "A source map can be at most 64 MB"})
		return
	}
	if err != nil {
		a.fail(w, r, invalid("The upload was cut short", nil))
		return
	}
	if err := symbolicate.Check(raw); err != nil {
		a.fail(w, r, invalid("That is not a source map: "+err.Error(), map[string]string{"body": "Not a source map"}))
		return
	}
	m := store.SourceMap{ID: store.NewID(), OrgID: proj.OrgID, ProjectID: proj.ID, Release: release, Name: name,
		SizeBytes: int64(len(raw)), CreatedAt: time.Now().UnixMilli()}
	if err := a.Store.PutSourceMap(r.Context(), m, symbolicate.Pack(raw)); err != nil {
		a.fail(w, r, err)
		return
	}
	writeJSON(w, http.StatusCreated, m)
}

func (a *API) deleteSourceMap(w http.ResponseWriter, r *http.Request, _ *principal, proj store.Project) {
	if err := a.Store.DeleteSourceMap(r.Context(), proj.ID, r.PathValue("sid")); err != nil {
		a.fail(w, r, err)
		return
	}
	noContent(w)
}

// deleteSourceMaps removes every map of ?release= (the maps uploaded
// without a release when it is empty).
func (a *API) deleteSourceMaps(w http.ResponseWriter, r *http.Request, _ *principal, proj store.Project) {
	if !r.URL.Query().Has("release") {
		a.fail(w, r, invalid("Name the release to delete", map[string]string{"release": "Required"}))
		return
	}
	n, err := a.Store.DeleteSourceMaps(r.Context(), proj.ID, r.URL.Query().Get("release"))
	answer(a, w, r, map[string]int{"deleted": n}, err)
}

// occurrenceView is an error occurrence with its stack read frame by
// frame, mapped back to source where a source map covers it.
type occurrenceView struct {
	store.Occurrence
	Frames []symbolicate.Frame `json:"frames"`
}

func (a *API) occurrenceViews(r *http.Request, projectID string, list []store.Occurrence) []occurrenceView {
	out := make([]occurrenceView, len(list))
	// Most occurrences of a group share one stack: it is resolved once.
	done := map[string][]symbolicate.Frame{}
	for i, o := range list {
		out[i] = occurrenceView{Occurrence: o, Frames: []symbolicate.Frame{}}
		var p struct {
			Stack string `json:"stack"`
		}
		if json.Unmarshal([]byte(o.Props), &p) != nil || p.Stack == "" {
			continue
		}
		key := o.Release + "\x00" + p.Stack
		frames, ok := done[key]
		if !ok {
			if frames = a.Symbols.Resolve(r.Context(), projectID, o.Release, p.Stack); frames == nil {
				frames = []symbolicate.Frame{}
			}
			done[key] = frames
		}
		out[i].Frames = frames
	}
	return out
}

// Flags.

// evaluateFlags answers which flags one person gets, for a backend:
// { id, traits } in, { flags: { key: false | true | "variant" } } out.
func (a *API) evaluateFlags(w http.ResponseWriter, r *http.Request, _ *principal, proj store.Project) {
	var in struct {
		ID     string         `json:"id"`
		Traits map[string]any `json:"traits"`
	}
	if err := decode(r, &in); err != nil {
		a.fail(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"flags": flags.Evaluate(projectSettings(proj).Flags, in.ID, in.Traits)})
}
