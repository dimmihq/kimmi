package sqlstore

import (
	"cmp"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/dimmihq/kimmi/internal/store"
)

// signupGrace is how long after the recorded sign-up a visit may begin and
// still be the one that led to it: a backend's clock and a browser's differ.
const signupGrace = 5 * 60 * 1000

func (d *DB) PutPeople(ctx context.Context, people []store.Person, at int64) error {
	err := d.tx(ctx, func(c conn) error {
		for part := range slices.Chunk(people, rowsPerStatement) {
			args := make([]any, 0, len(part)*6)
			for _, p := range part {
				args = append(args, p.ProjectID, p.ExternalID, p.OrgID, p.Traits, p.SignedUpAt, at)
			}
			if _, err := c.exec(ctx, `INSERT INTO people (project_id, external_id, org_id, traits, signed_up_at, updated_at)
				VALUES `+valueRows(len(part), 6)+`
				ON CONFLICT (project_id, external_id) DO UPDATE SET traits = excluded.traits,
					signed_up_at = excluded.signed_up_at, updated_at = excluded.updated_at`, args...); err != nil {
				return err
			}
		}
		return nil
	})
	if err != nil {
		return fmt.Errorf("put people: %w", err)
	}
	return nil
}

func (d *DB) DeletePeople(ctx context.Context, projectID, externalID string, prefix bool) error {
	cond, args := "external_id = ?", []any{projectID, externalID}
	if prefix {
		cond, args = "SUBSTR(external_id, 1, ?) = ?", []any{projectID, utf8.RuneCountInString(externalID), externalID}
	}
	err := d.tx(ctx, func(c conn) error {
		_, err := c.exec(ctx, "DELETE FROM people WHERE project_id = ? AND "+cond, args...)
		return err
	})
	if err != nil {
		return fmt.Errorf("delete people: %w", err)
	}
	return nil
}

// keepOrigins remembers where identified people came from before the visit
// that says so passes the retention: the source of a sign-up is worth
// knowing for as long as the person is. Anonymous visitors leave nothing.
func keepOrigins(ctx context.Context, c conn, projectID string, before int64) error {
	_, err := c.exec(ctx, `INSERT INTO origins (project_id, visitor_key, at, source, channel, campaign, landing)
		SELECT project_id, visitor_key, started_at, referrer, channel, utm_campaign, entry_path FROM (
			SELECT v.*, ROW_NUMBER() OVER (PARTITION BY v.visitor_key ORDER BY v.started_at, v.id) AS n
			FROM visits v JOIN visitors p ON p.project_id = v.project_id AND 'a:' || p.anonymous_id = v.visitor_key
			WHERE v.project_id = ? AND v.device <> ? AND p.external_id IS NOT NULL
		) AS firsts WHERE n = 1 AND last_at < ?
		ON CONFLICT (project_id, visitor_key) DO NOTHING`, projectID, store.DeviceServer, before)
	if err != nil {
		return err
	}
	return keepSignups(ctx, c, projectID, before)
}

// signupKey marks what a sign-up event said among the kept origins, beside
// the first visit kept under the visitor's own key.
const signupKey = "signup:"

// keepSignups keeps the time of a person's sign-up event, and the origin it
// named, before the event passes the retention.
func keepSignups(ctx context.Context, c conn, projectID string, before int64) error {
	rows, err := c.query(ctx, `SELECT v.visitor_key, e.ts, e.props FROM events e
		JOIN visits v ON v.id = e.visit_id AND v.project_id = e.project_id
		JOIN visitors p ON p.project_id = v.project_id AND 'a:' || p.anonymous_id = v.visitor_key
		WHERE e.project_id = ? AND e.kind = ? AND e.name = ? AND e.ts < ? AND p.external_id IS NOT NULL
		ORDER BY e.ts, e.id`, projectID, store.KindTrack, store.SignupEvent, before)
	if err != nil {
		return err
	}
	kept := map[string]*store.Origin{}
	for rows.Next() {
		var key, props string
		var ts int64
		if err := rows.Scan(&key, &ts, &props); err != nil {
			_ = rows.Close()
			return err
		}
		if kept[key] == nil {
			o := toldOrigin(props, ts)
			kept[key] = &o
		}
	}
	if err := cmp.Or(rows.Err(), rows.Close()); err != nil {
		return err
	}
	for key, o := range kept {
		if _, err := c.exec(ctx, `INSERT INTO origins (project_id, visitor_key, at, source, channel, campaign, landing)
			VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT (project_id, visitor_key) DO NOTHING`,
			projectID, signupKey+key, o.At, o.Source, o.Channel, o.Campaign, o.Landing); err != nil {
			return err
		}
	}
	return nil
}

// toldOrigin reads where a sign-up event says the person came from.
func toldOrigin(props string, ts int64) store.Origin {
	p := parseTraits(props)
	return store.Origin{Source: text(p, "source"), Channel: text(p, "channel"), Campaign: text(p, "campaign"),
		Landing: text(p, "landing"), At: ts}
}

// signedUp notes a sign-up event; the first one counts.
func (u *userFacts) signedUp(o store.Origin) {
	if u.event != 0 && u.event <= o.At {
		return
	}
	u.event, u.told = o.At, nil
	if o.Source != "" || o.Campaign != "" || o.Landing != "" {
		o.Source = cmp.Or(o.Source, "Direct")
		u.told = &o
	}
}

// userFacts is what the report gathers on one person before it is shown.
type userFacts struct {
	store.ProductUser
	said    int64 // when the backend or a trait says they signed up
	event   int64 // when the sign-up event happened
	first   int64 // when kimmi first saw them
	seen    int64 // when the browser in VisitorID was last seen
	origin  *store.Origin
	told    *store.Origin // what the sign-up event says of where they came from
	actions map[string]int
}

func parseTraits(raw string) map[string]any {
	var t map[string]any
	if raw != "" {
		_ = json.Unmarshal([]byte(raw), &t)
	}
	return t
}

func text(m map[string]any, keys ...string) string {
	for _, k := range keys {
		if s, ok := m[k].(string); ok && strings.TrimSpace(s) != "" {
			return strings.TrimSpace(s)
		}
	}
	return ""
}

// moment reads a time given as milliseconds or as RFC 3339 (0: neither).
func moment(v any) int64 {
	switch t := v.(type) {
	case float64:
		return int64(t)
	case string:
		if at, err := time.Parse(time.RFC3339, t); err == nil {
			return at.UnixMilli()
		}
	}
	return 0
}

func earliest(a, b int64) int64 {
	if a == 0 || (b != 0 && b < a) {
		return b
	}
	return a
}

// learn adds what a set of traits says about a person.
func (u *userFacts) learn(traits map[string]any) {
	u.said = earliest(u.said, moment(traits["signedUpAt"]))
	u.Name = cmp.Or(u.Name, text(traits, "name"))
	u.Email = cmp.Or(u.Email, text(traits, "email"))
	if a := text(traits, "workspaceName", "company", "account", "organization"); a != "" && !slices.Contains(u.Accounts, a) {
		u.Accounts = append(u.Accounts, a)
	}
}

// Users gathers people from two sides: those a backend listed (PutPeople)
// and those a browser named (identify). One person is one trait userId or,
// without it, one external id, so someone with two workspaces or two
// browsers counts once.
func (d *DB) Users(ctx context.Context, q store.UsersQuery) (store.Users, error) {
	byID := map[string]*userFacts{}
	person := func(external string, traits map[string]any) *userFacts {
		id := cmp.Or(text(traits, "userId"), external)
		u := byID[id]
		if u == nil {
			u = &userFacts{ProductUser: store.ProductUser{ID: id, Accounts: []string{}}, actions: map[string]int{}}
			byID[id] = u
		}
		u.learn(traits)
		return u
	}
	byKey := map[string]*userFacts{}
	err := d.each(ctx, "SELECT external_id, traits, signed_up_at FROM people WHERE project_id = ? ORDER BY external_id", []any{q.ProjectID},
		func(rows *sql.Rows) error {
			var external, traits string
			var at int64
			if err := rows.Scan(&external, &traits, &at); err != nil {
				return err
			}
			u := person(external, parseTraits(traits))
			u.said = earliest(u.said, at)
			byKey["u:"+external] = u
			return nil
		})
	if err != nil {
		return store.Users{}, fmt.Errorf("users: people: %w", err)
	}
	err = d.each(ctx, `SELECT id, anonymous_id, external_id, COALESCE(name, ''), COALESCE(email, ''), COALESCE(traits, ''),
			country, country_code, first_seen, last_seen
		FROM visitors WHERE project_id = ? AND external_id IS NOT NULL ORDER BY first_seen, id`, []any{q.ProjectID},
		func(rows *sql.Rows) error {
			var id, anonymous, external, name, email, traits, country, code string
			var first, last int64
			if err := rows.Scan(&id, &anonymous, &external, &name, &email, &traits, &country, &code, &first, &last); err != nil {
				return err
			}
			u := person(external, parseTraits(traits))
			u.Name, u.Email = cmp.Or(name, u.Name), cmp.Or(email, u.Email)
			u.first = earliest(u.first, first)
			u.LastSeen = max(u.LastSeen, last)
			if last >= u.seen {
				u.seen, u.VisitorID, u.Country, u.CountryCode = last, id, country, code
			}
			byKey["a:"+anonymous], byKey["u:"+external] = u, u
			return nil
		})
	if err != nil {
		return store.Users{}, fmt.Errorf("users: visitors: %w", err)
	}

	// What was kept of first visits that have since been deleted.
	err = d.each(ctx, "SELECT visitor_key, at, source, channel, campaign, landing FROM origins WHERE project_id = ? ORDER BY at", []any{q.ProjectID},
		func(rows *sql.Rows) error {
			var key string
			var o store.Origin
			if err := rows.Scan(&key, &o.At, &o.Source, &o.Channel, &o.Campaign, &o.Landing); err != nil {
				return err
			}
			if of, ok := strings.CutPrefix(key, signupKey); ok {
				if u := byKey[of]; u != nil {
					u.signedUp(o)
				}
				return nil
			}
			if u := byKey[key]; u != nil && u.origin == nil {
				o.Source = cmp.Or(o.Source, "Direct")
				u.origin = &o
			}
			return nil
		})
	if err != nil {
		return store.Users{}, fmt.Errorf("users: origins: %w", err)
	}

	named := `(EXISTS (SELECT 1 FROM visitors p WHERE p.project_id = v.project_id AND p.external_id IS NOT NULL
		AND 'a:' || p.anonymous_id = v.visitor_key) OR v.visitor_key LIKE 'u:%')`
	err = d.each(ctx, `SELECT v.visitor_key, v.started_at, v.last_at, v.referrer, v.channel, v.utm_campaign, v.entry_path
		FROM visits v WHERE v.project_id = ? AND v.device <> ? AND `+named+` ORDER BY v.started_at, v.id`,
		[]any{q.ProjectID, store.DeviceServer}, func(rows *sql.Rows) error {
			var key string
			var last int64
			var o store.Origin
			if err := rows.Scan(&key, &o.At, &last, &o.Source, &o.Channel, &o.Campaign, &o.Landing); err != nil {
				return err
			}
			u := byKey[key]
			if u == nil {
				return nil
			}
			o.Source = cmp.Or(o.Source, "Direct")
			u.Visits++
			u.LastSeen = max(u.LastSeen, last)
			if u.origin == nil {
				u.origin = &o
			}
			return nil
		})
	if err != nil {
		return store.Users{}, fmt.Errorf("users: visits: %w", err)
	}
	// Names that start with $ are the SDK's own (outbound links, forms).
	err = d.each(ctx, `SELECT v.visitor_key, e.ts, e.name, e.path, e.props FROM events e
		JOIN visits v ON v.id = e.visit_id AND v.project_id = e.project_id
		WHERE e.project_id = ? AND e.kind = ? AND e.name NOT LIKE '$%' AND `+named+` ORDER BY e.ts, e.id`,
		[]any{q.ProjectID, store.KindTrack}, func(rows *sql.Rows) error {
			var key, name, path, props string
			var ts int64
			if err := rows.Scan(&key, &ts, &name, &path, &props); err != nil {
				return err
			}
			u := byKey[key]
			if u == nil {
				return nil
			}
			u.LastSeen = max(u.LastSeen, ts)
			if name != store.SignupEvent {
				u.Actions++
				u.actions[name]++
				return nil
			}
			if u.event == 0 {
				u.SignupPath = path
			}
			u.signedUp(toldOrigin(props, ts))
			return nil
		})
	if err != nil {
		return store.Users{}, fmt.Errorf("users: events: %w", err)
	}
	return usersReport(q, byID), nil
}

// settle decides when the person signed up and where they came from. A
// first visit that began after the sign-up says nothing about it, as when
// kimmi was added to a site that already had users. Nor does a sign-up event
// long after the date the backend gives: that person only passed by the
// sign-up page again.
func (u *userFacts) settle() {
	if u.said != 0 && u.event > u.said+store.DayMs {
		u.told, u.SignupPath = nil, ""
	}
	u.SignedUpAt = cmp.Or(u.said, u.event)
	u.Exact = u.SignedUpAt != 0
	if !u.Exact {
		u.SignedUpAt = u.first
	}
	if u.origin != nil && u.origin.At <= u.SignedUpAt+signupGrace {
		u.Origin = u.origin
	}
	if u.told != nil && (u.Origin == nil || (u.Origin.Source == "Direct" && u.told.Source != "Direct")) {
		u.Origin = u.told
	}
	u.TopActions = ranked(u.actions, 5)
}

func ranked(counts map[string]int, limit int) []store.NameCount {
	out := make([]store.NameCount, 0, len(counts))
	for name, n := range counts {
		out = append(out, store.NameCount{Name: name, Count: n})
	}
	slices.SortFunc(out, func(a, b store.NameCount) int {
		return cmp.Or(cmp.Compare(b.Count, a.Count), cmp.Compare(a.Name, b.Name))
	})
	return out[:min(len(out), limit)]
}

func usersReport(q store.UsersQuery, byID map[string]*userFacts) store.Users {
	out := store.Users{Total: len(byID), Days: []store.SignupDay{}, Items: make([]store.ProductUser, 0, len(byID))}
	first := (q.From + q.DayOffsetMs) / store.DayMs
	for day := first; day <= (q.To-1+q.DayOffsetMs)/store.DayMs; day++ {
		out.Days = append(out.Days, store.SignupDay{Date: dayLabel(day)})
	}
	sources, channels, campaigns, landings, countries := map[string]int{}, map[string]int{}, map[string]int{}, map[string]int{}, map[string]int{}
	count := func(m map[string]int, name string) {
		if name != "" {
			m[name]++
		}
	}
	for _, u := range byID {
		u.settle()
		out.Items = append(out.Items, u.ProductUser)
		if u.LastSeen >= q.From && u.LastSeen < q.To {
			out.Active++
		}
		if u.SignedUpAt >= q.PrevFrom && u.SignedUpAt < q.From {
			out.Previous++
		}
		if u.SignedUpAt < q.From || u.SignedUpAt >= q.To {
			continue
		}
		out.Signups++
		if u.Actions == 0 {
			out.Idle++
		}
		out.Days[(u.SignedUpAt+q.DayOffsetMs)/store.DayMs-first].Signups++
		count(countries, u.Country)
		if u.Origin == nil {
			count(sources, "Unknown")
			continue
		}
		count(sources, u.Origin.Source)
		count(channels, u.Origin.Channel)
		count(campaigns, u.Origin.Campaign)
		count(landings, u.Origin.Landing)
	}
	out.Sources, out.Channels, out.Campaigns = ranked(sources, 10), ranked(channels, 10), ranked(campaigns, 10)
	out.Landings, out.Countries = ranked(landings, 10), ranked(countries, 10)
	slices.SortFunc(out.Items, func(a, b store.ProductUser) int {
		return cmp.Or(cmp.Compare(b.SignedUpAt, a.SignedUpAt), cmp.Compare(a.ID, b.ID))
	})
	if q.Limit > 0 && len(out.Items) > q.Limit {
		out.Items = out.Items[:q.Limit]
	}
	return out
}

func (d *DB) Journey(ctx context.Context, projectID, anonymousID string, limit int) (*store.Origin, []store.JourneyEvent, error) {
	key := "a:" + anonymousID
	o := &store.Origin{}
	err := d.r.row(ctx, `SELECT at, source, channel, campaign, landing FROM (
			SELECT at, source, channel, campaign, landing FROM origins WHERE project_id = ? AND visitor_key = ?
			UNION ALL
			SELECT started_at, referrer, channel, utm_campaign, entry_path FROM visits WHERE project_id = ? AND visitor_key = ? AND device <> ?
		) AS firsts ORDER BY at LIMIT 1`, projectID, key, projectID, key, store.DeviceServer).
		Scan(&o.At, &o.Source, &o.Channel, &o.Campaign, &o.Landing)
	switch {
	case errors.Is(err, sql.ErrNoRows):
		o = nil
	case err != nil:
		return nil, nil, fmt.Errorf("journey: %w", err)
	default:
		o.Source = cmp.Or(o.Source, "Direct")
	}
	events := []store.JourneyEvent{}
	err = d.each(ctx, `SELECT e.ts, e.kind, e.name, e.path, e.label, e.props, e.visit_id FROM events e
		JOIN visits v ON v.id = e.visit_id AND v.project_id = e.project_id
		WHERE e.project_id = ? AND v.visitor_key = ? AND e.kind IN ('page', 'track') ORDER BY e.ts DESC, e.id DESC LIMIT ?`,
		[]any{projectID, key, limit}, func(rows *sql.Rows) error {
			var e store.JourneyEvent
			if err := rows.Scan(&e.Ts, &e.Kind, &e.Name, &e.Path, &e.Label, &e.Props, &e.VisitID); err != nil {
				return err
			}
			events = append(events, e)
			return nil
		})
	if err != nil {
		return nil, nil, fmt.Errorf("journey: %w", err)
	}
	return o, events, nil
}
