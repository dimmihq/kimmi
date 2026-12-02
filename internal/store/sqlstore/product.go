package sqlstore

import (
	"cmp"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"path"
	"slices"
	"strconv"

	"github.com/dimmihq/kimmi/internal/store"
)

func (d *DB) LatestVisit(ctx context.Context, projectID, visitorKey string, since int64) (string, error) {
	var id string
	err := d.r.row(ctx, `SELECT id FROM visits WHERE project_id = ? AND visitor_key = ? AND last_at >= ?
		ORDER BY last_at DESC LIMIT 1`, projectID, visitorKey, since).Scan(&id)
	if errors.Is(err, sql.ErrNoRows) {
		return "", nil
	}
	if err != nil {
		return "", fmt.Errorf("latest visit: %w", err)
	}
	return id, nil
}

func (d *DB) VisitorKeyOf(ctx context.Context, projectID, externalID string) (string, error) {
	var anon string
	err := d.r.row(ctx, `SELECT anonymous_id FROM visitors WHERE project_id = ? AND external_id = ?
		ORDER BY last_seen DESC LIMIT 1`, projectID, externalID).Scan(&anon)
	if errors.Is(err, sql.ErrNoRows) {
		return "", nil
	}
	if err != nil {
		return "", fmt.Errorf("visitor key: %w", err)
	}
	return "a:" + anon, nil
}

// propText is a property value as a breakdown shows it; ok is false for
// values that are not worth a row (objects, arrays, long text).
func propText(v any) (string, bool) {
	switch t := v.(type) {
	case string:
		if len(t) > 120 {
			return "", false
		}
		return t, true
	case float64:
		return strconv.FormatFloat(t, 'f', -1, 64), true
	case bool:
		return strconv.FormatBool(t), true
	case nil:
		return "null", true
	}
	return "", false
}

func (d *DB) EventDetail(ctx context.Context, q store.AnalyticsQuery, name, prop string) (store.EventDetail, error) {
	out := store.EventDetail{Name: name, Prop: prop, Days: []store.EventDay{}, Props: []string{}, Values: []store.PropValue{}}
	first, last := days(q)
	index := map[int64]int{}
	for day := first; day <= last; day++ {
		index[day] = len(out.Days)
		out.Days = append(out.Days, store.EventDay{Date: dayLabel(day)})
	}
	from, f := eventScope(q, false)
	f.add("e.kind = ? AND e.name = ?", store.KindTrack, name)
	type valueStat struct {
		store.PropValue
		visits map[string]struct{}
	}
	var (
		n         int
		visits    = map[string]struct{}{}
		dayVisits = make([]map[string]struct{}, len(out.Days))
		keys      = map[string]int{}
		values    = map[string]*valueStat{}
	)
	err := d.each(ctx, "SELECT e.ts, e.visit_id, e.value, e.props"+from+f.sql()+" ORDER BY e.ts DESC LIMIT ?", append(f.args, scanCap+1),
		func(rows *sql.Rows) error {
			var ts int64
			var visit, props string
			var value float64
			if err := rows.Scan(&ts, &visit, &value, &props); err != nil {
				return err
			}
			if n++; n > scanCap {
				out.Truncated = true
				return nil
			}
			out.Count++
			out.Value += value
			visits[visit] = struct{}{}
			if i, ok := index[(ts+q.DayOffsetMs)/store.DayMs]; ok {
				day := &out.Days[i]
				day.Count++
				day.Value += value
				if dayVisits[i] == nil {
					dayVisits[i] = map[string]struct{}{}
				}
				dayVisits[i][visit] = struct{}{}
			}
			var obj map[string]any
			if props != "" {
				_ = json.Unmarshal([]byte(props), &obj)
			}
			for k, v := range obj {
				if _, ok := propText(v); ok {
					keys[k]++
				}
			}
			if prop == "" {
				return nil
			}
			text := "(none)"
			if v, has := obj[prop]; has {
				if t, ok := propText(v); ok {
					text = t
				}
			}
			s := values[text]
			if s == nil {
				s = &valueStat{PropValue: store.PropValue{Value: text}, visits: map[string]struct{}{}}
				values[text] = s
			}
			s.Count++
			s.Sum += value
			s.visits[visit] = struct{}{}
			return nil
		})
	if err != nil {
		return out, fmt.Errorf("event detail: %w", err)
	}
	out.Visits = len(visits)
	for i, set := range dayVisits {
		out.Days[i].Visits = len(set)
	}
	for k := range keys {
		out.Props = append(out.Props, k)
	}
	slices.SortFunc(out.Props, func(a, b string) int { return cmp.Or(cmp.Compare(keys[b], keys[a]), cmp.Compare(a, b)) })
	if len(out.Props) > 50 {
		out.Props = out.Props[:50]
	}
	for _, s := range values {
		s.Visits = len(s.visits)
		out.Values = append(out.Values, s.PropValue)
	}
	slices.SortFunc(out.Values, func(a, b store.PropValue) int {
		return cmp.Or(cmp.Compare(b.Count, a.Count), cmp.Compare(a.Value, b.Value))
	})
	if len(out.Values) > 50 {
		out.Values = out.Values[:50]
	}
	return out, nil
}

func (d *DB) ExportVisits(ctx context.Context, projectID string, from, to int64, fn func(store.ExportVisit) error) error {
	err := d.each(ctx, `SELECT id, visitor_key, started_at, last_at, engaged_ms, pageviews, actions, entry_path, exit_path,
			referrer, channel, utm_source, utm_medium, utm_campaign, country_code, device, browser, os, language, release, is_returning
		FROM visits WHERE project_id = ? AND started_at >= ? AND started_at < ? ORDER BY started_at, id`, []any{projectID, from, to},
		func(rows *sql.Rows) error {
			var v store.ExportVisit
			if err := rows.Scan(&v.ID, &v.VisitorKey, &v.StartedAt, &v.LastAt, &v.EngagedMs, &v.Pageviews, &v.Actions, &v.EntryPath, &v.ExitPath,
				&v.Referrer, &v.Channel, &v.UTMSource, &v.UTMMedium, &v.UTMCampaign, &v.CountryCode, &v.Device, &v.Browser, &v.OS,
				&v.Language, &v.Release, &v.Returning); err != nil {
				return err
			}
			return fn(v)
		})
	if err != nil {
		return fmt.Errorf("export visits: %w", err)
	}
	return nil
}

func (d *DB) ExportEvents(ctx context.Context, projectID string, from, to int64, fn func(store.ExportEvent) error) error {
	// Clicks and page leaves are what heatmaps and time on page are made
	// of: far too many, and of no use in a spreadsheet.
	err := d.each(ctx, `SELECT e.ts, e.kind, e.name, e.path, e.label, e.value, e.props, e.visit_id, COALESCE(v.visitor_key, ''),
			COALESCE(v.country_code, ''), COALESCE(v.device, ''), COALESCE(v.browser, ''), COALESCE(v.os, ''),
			COALESCE(v.referrer, ''), COALESCE(v.channel, ''), COALESCE(v.release, '')
		FROM events e LEFT JOIN visits v ON v.id = e.visit_id AND v.project_id = e.project_id
		WHERE e.project_id = ? AND e.ts >= ? AND e.ts < ? AND e.kind NOT IN ('click', 'leave', 'vital')
		ORDER BY e.ts, e.id`, []any{projectID, from, to},
		func(rows *sql.Rows) error {
			var e store.ExportEvent
			if err := rows.Scan(&e.Ts, &e.Kind, &e.Name, &e.Path, &e.Label, &e.Value, &e.Props, &e.VisitID, &e.VisitorKey,
				&e.CountryCode, &e.Device, &e.Browser, &e.OS, &e.Referrer, &e.Channel, &e.Release); err != nil {
				return err
			}
			return fn(e)
		})
	if err != nil {
		return fmt.Errorf("export events: %w", err)
	}
	return nil
}

func (d *DB) PutSourceMap(ctx context.Context, m store.SourceMap, data []byte) error {
	_, err := d.w.exec(ctx, `INSERT INTO sourcemaps (id, org_id, project_id, release, name, base, size_bytes, data, created_at)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT (project_id, release, name) DO UPDATE SET size_bytes = excluded.size_bytes, data = excluded.data, created_at = excluded.created_at`,
		m.ID, m.OrgID, m.ProjectID, m.Release, m.Name, path.Base(m.Name), m.SizeBytes, data, m.CreatedAt)
	if err != nil {
		return fmt.Errorf("put source map: %w", err)
	}
	return nil
}

func (d *DB) sourceMaps(ctx context.Context, where string, args ...any) ([]store.SourceMap, error) {
	out := []store.SourceMap{}
	err := d.each(ctx, "SELECT id, release, name, size_bytes, created_at FROM sourcemaps WHERE "+where+" ORDER BY created_at DESC, name", args,
		func(rows *sql.Rows) error {
			var m store.SourceMap
			if err := rows.Scan(&m.ID, &m.Release, &m.Name, &m.SizeBytes, &m.CreatedAt); err != nil {
				return err
			}
			out = append(out, m)
			return nil
		})
	if err != nil {
		return nil, fmt.Errorf("list source maps: %w", err)
	}
	return out, nil
}

func (d *DB) ListSourceMaps(ctx context.Context, projectID string) ([]store.SourceMap, error) {
	return d.sourceMaps(ctx, "project_id = ?", projectID)
}

func (d *DB) FindSourceMaps(ctx context.Context, projectID, base string) ([]store.SourceMap, error) {
	return d.sourceMaps(ctx, "project_id = ? AND base = ?", projectID, base)
}

func (d *DB) SourceMapData(ctx context.Context, projectID, id string) ([]byte, error) {
	var data []byte
	if err := d.r.row(ctx, "SELECT data FROM sourcemaps WHERE id = ? AND project_id = ?", id, projectID).Scan(&data); err != nil {
		return nil, fmt.Errorf("source map: %w", notFound(err))
	}
	return data, nil
}

func (d *DB) DeleteSourceMap(ctx context.Context, projectID, id string) error {
	if err := mustAffect(d.w.exec(ctx, "DELETE FROM sourcemaps WHERE id = ? AND project_id = ?", id, projectID)); err != nil {
		return fmt.Errorf("delete source map: %w", err)
	}
	return nil
}

func (d *DB) DeleteSourceMaps(ctx context.Context, projectID, release string) (int, error) {
	res, err := d.w.exec(ctx, "DELETE FROM sourcemaps WHERE project_id = ? AND release = ?", projectID, release)
	if err != nil {
		return 0, fmt.Errorf("delete source maps: %w", err)
	}
	n, err := res.RowsAffected()
	return int(n), err
}
