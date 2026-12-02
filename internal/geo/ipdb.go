package geo

import (
	"compress/gzip"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"net/netip"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"github.com/oschwald/maxminddb-golang/v2"
)

// Levels of the IP database an instance can turn on.
const (
	LevelOff     = "off"
	LevelCountry = "country" // about 8 MB on disk
	LevelCity    = "city"    // about 120 MB on disk
)

// StateName is the instance state the chosen level is kept under.
const StateName = "geo"

// source is where the database comes from: DB-IP's Lite files, free under
// CC BY 4.0, published once a month and fetched without an account. kimmi
// does not ship them: an instance downloads its own copy when an owner
// turns the lookup on.
const source = "https://download.db-ip.com/free/dbip-%s-lite-%s.mmdb.gz"

// maxDatabaseBytes stops a download that is not what it claims to be.
const maxDatabaseBytes = 512 << 20

// StateStore keeps the instance's choice, shared by every node.
type StateStore interface {
	GetState(ctx context.Context, projectID, name string) (string, error)
	SetState(ctx context.Context, projectID, name, value string, at int64) error
}

// Status is what the instance page shows.
type Status struct {
	Level string `json:"level"`
	// Loaded is the level of the database this node answers from ("off"
	// while it has none), Release its month ("2026-11").
	Loaded      string `json:"loaded"`
	Release     string `json:"release"`
	SizeBytes   int64  `json:"sizeBytes"`
	Downloading bool   `json:"downloading"`
	Error       string `json:"error"`
	CheckedAt   int64  `json:"checkedAt"`
}

// Resolver places a visitor: by their address when the instance has an IP
// database, by their time zone otherwise. The address is looked up in
// memory and never stored.
type Resolver struct {
	Dir    string
	State  StateStore
	Log    *slog.Logger
	Client *http.Client
	// Source overrides the download address (tests): it takes the level
	// and the month.
	Source string

	mu     sync.RWMutex
	db     *maxminddb.Reader
	status Status
	// sync runs one at a time.
	syncing sync.Mutex
}

// NewResolver returns a resolver that answers from time zones until Sync
// has loaded a database.
func NewResolver(dir string, state StateStore, log *slog.Logger) *Resolver {
	return &Resolver{Dir: dir, State: state, Log: log, Client: &http.Client{Timeout: 10 * time.Minute},
		status: Status{Level: LevelOff, Loaded: LevelOff}}
}

type record struct {
	Country struct {
		ISOCode string            `maxminddb:"iso_code"`
		Names   map[string]string `maxminddb:"names"`
	} `maxminddb:"country"`
	City struct {
		Names map[string]string `maxminddb:"names"`
	} `maxminddb:"city"`
}

// Place is where the visitor at ip is; tz is the time zone their browser
// reports, used when the address says nothing. A nil resolver goes by the
// time zone alone.
func (r *Resolver) Place(ip netip.Addr, tz string) Place {
	fallback := FromTimezone(tz)
	if r == nil || !ip.IsValid() || ip.IsLoopback() || ip.IsPrivate() || ip.IsLinkLocalUnicast() || ip.IsUnspecified() {
		return fallback
	}
	r.mu.RLock()
	defer r.mu.RUnlock()
	if r.db == nil {
		return fallback
	}
	var rec record
	if err := r.db.Lookup(ip).Decode(&rec); err != nil || rec.Country.ISOCode == "" {
		return fallback
	}
	code := strings.ToUpper(rec.Country.ISOCode)
	p := Place{CountryCode: code, Country: CountryName(code), City: rec.City.Names["en"]}
	if p.Country == "" {
		p.Country = rec.Country.Names["en"]
	}
	// A country database knows no city: the time zone's is kept while it
	// lies in the same country.
	if p.City == "" && fallback.CountryCode == code {
		p.City = fallback.City
	}
	return p
}

// Status reports the choice and what this node has loaded.
func (r *Resolver) Status() Status {
	r.mu.RLock()
	defer r.mu.RUnlock()
	return r.status
}

// SetLevel stores the instance's choice. Sync acts on it.
func (r *Resolver) SetLevel(ctx context.Context, level string) error {
	if level != LevelOff && level != LevelCountry && level != LevelCity {
		return fmt.Errorf("geo level %q must be off, country or city", level)
	}
	b, _ := json.Marshal(map[string]string{"level": level})
	if err := r.State.SetState(ctx, "", StateName, string(b), time.Now().UnixMilli()); err != nil {
		return err
	}
	r.mu.Lock()
	r.status.Level, r.status.Error = level, ""
	if level != LevelOff && r.status.Loaded != level {
		r.status.Downloading = true
	}
	r.mu.Unlock()
	return nil
}

func (r *Resolver) level(ctx context.Context) (string, error) {
	raw, err := r.State.GetState(ctx, "", StateName)
	if err != nil {
		return "", err
	}
	var v struct {
		Level string `json:"level"`
	}
	if raw == "" || json.Unmarshal([]byte(raw), &v) != nil || (v.Level != LevelCountry && v.Level != LevelCity) {
		return LevelOff, nil
	}
	return v.Level, nil
}

// Run keeps this node in step with the instance's choice, and fetches the
// new month's database when there is one.
func (r *Resolver) Run(ctx context.Context) {
	t := time.NewTicker(time.Minute)
	defer t.Stop()
	for {
		r.Sync(ctx)
		select {
		case <-ctx.Done():
			r.close()
			return
		case <-t.C:
		}
	}
}

func (r *Resolver) close() {
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.db != nil {
		r.db.Close()
		r.db = nil
	}
}

func month(t time.Time) string { return t.UTC().Format("2006-01") }

func (r *Resolver) file(level, release string) string {
	return filepath.Join(r.Dir, "dbip-"+level+"-lite-"+release+".mmdb")
}

// newest finds the latest database of a level on disk.
func (r *Resolver) newest(level string) (path, release string) {
	matches, _ := filepath.Glob(r.file(level, "*"))
	for _, m := range matches {
		rel := strings.TrimSuffix(strings.TrimPrefix(filepath.Base(m), "dbip-"+level+"-lite-"), ".mmdb")
		if rel > release {
			path, release = m, rel
		}
	}
	return path, release
}

// Sync loads, downloads or drops the database so this node matches the
// instance's choice. A failed download keeps what was loaded and is tried
// again an hour later.
func (r *Resolver) Sync(ctx context.Context) {
	r.syncing.Lock()
	defer r.syncing.Unlock()
	level, err := r.level(ctx)
	if err != nil {
		if ctx.Err() == nil {
			r.Log.Warn("read geo setting", "err", err)
		}
		return
	}
	now := time.Now()
	cur := r.Status()
	if level == LevelOff {
		if cur.Loaded != LevelOff || cur.Level != LevelOff || cur.Downloading {
			r.swap(nil, Status{Level: LevelOff, Loaded: LevelOff, CheckedAt: now.UnixMilli()})
			r.removeExcept("")
		}
		return
	}
	path, release := r.newest(level)
	if cur.Loaded != level || cur.Release != release {
		if path != "" {
			if err := r.load(level, path, release); err != nil {
				r.Log.Warn("open geo database", "path", path, "err", err)
				os.Remove(path)
				path, release = "", ""
			}
		}
	}
	want := month(now)
	if release >= want {
		r.note(level, "")
		return
	}
	// One attempt an hour while the wanted month is missing: DB-IP
	// publishes early in the month, and an instance may be offline.
	if cur.Level == level && cur.Error != "" && now.UnixMilli()-cur.CheckedAt < time.Hour.Milliseconds() {
		return
	}
	r.mu.Lock()
	r.status.Level, r.status.Downloading = level, true
	r.mu.Unlock()
	got, rel, err := r.download(ctx, level, now)
	if err != nil {
		if ctx.Err() == nil {
			r.Log.Warn("download geo database", "level", level, "err", err)
		}
		// An older month still answers: only a missing database is an error.
		msg := ""
		if release == "" {
			msg = err.Error()
		} else {
			// Remember the attempt so the next one waits an hour.
			msg = "A newer database could not be fetched: " + err.Error()
		}
		r.note(level, msg)
		return
	}
	if rel == release {
		r.note(level, "")
		return
	}
	if err := r.load(level, got, rel); err != nil {
		os.Remove(got)
		r.note(level, err.Error())
		return
	}
	r.removeExcept(got)
	r.Log.Info("geo database loaded", "level", level, "release", rel)
}

func (r *Resolver) note(level, problem string) {
	r.mu.Lock()
	r.status.Level, r.status.Downloading, r.status.Error, r.status.CheckedAt = level, false, problem, time.Now().UnixMilli()
	r.mu.Unlock()
}

func (r *Resolver) swap(db *maxminddb.Reader, st Status) {
	r.mu.Lock()
	old := r.db
	r.db, r.status = db, st
	r.mu.Unlock()
	if old != nil {
		old.Close()
	}
}

func (r *Resolver) load(level, path, release string) error {
	db, err := maxminddb.Open(path)
	if err != nil {
		return err
	}
	var size int64
	if info, err := os.Stat(path); err == nil {
		size = info.Size()
	}
	r.swap(db, Status{Level: level, Loaded: level, Release: release, SizeBytes: size, CheckedAt: time.Now().UnixMilli()})
	return nil
}

// removeExcept deletes every database file but keep.
func (r *Resolver) removeExcept(keep string) {
	matches, _ := filepath.Glob(filepath.Join(r.Dir, "dbip-*"))
	for _, m := range matches {
		if m != keep {
			os.Remove(m)
		}
	}
}

// download fetches this month's file, or last month's while this month's
// is not published yet.
func (r *Resolver) download(ctx context.Context, level string, now time.Time) (path, release string, err error) {
	if err := os.MkdirAll(r.Dir, 0o755); err != nil {
		return "", "", fmt.Errorf("create geo folder: %w", err)
	}
	for _, rel := range []string{month(now), month(now.AddDate(0, 0, -now.UTC().Day()))} {
		if existing := r.file(level, rel); fileExists(existing) {
			return existing, rel, nil
		}
		path, err = r.fetch(ctx, level, rel)
		if err == nil {
			return path, rel, nil
		}
		if !errors.Is(err, errNotPublished) {
			return "", "", err
		}
	}
	return "", "", err
}

var errNotPublished = errors.New("the database for this month is not published yet")

func fileExists(path string) bool {
	_, err := os.Stat(path)
	return err == nil
}

func (r *Resolver) fetch(ctx context.Context, level, release string) (string, error) {
	pattern := r.Source
	if pattern == "" {
		pattern = source
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, fmt.Sprintf(pattern, level, release), nil)
	if err != nil {
		return "", err
	}
	req.Header.Set("User-Agent", "kimmi")
	res, err := r.Client.Do(req)
	if err != nil {
		return "", err
	}
	defer res.Body.Close()
	if res.StatusCode == http.StatusNotFound {
		return "", errNotPublished
	}
	if res.StatusCode != http.StatusOK {
		return "", fmt.Errorf("db-ip.com answered %s", res.Status)
	}
	zr, err := gzip.NewReader(res.Body)
	if err != nil {
		return "", fmt.Errorf("the download is not a gzip file: %w", err)
	}
	tmp, err := os.CreateTemp(r.Dir, "dbip-download-*")
	if err != nil {
		return "", err
	}
	defer os.Remove(tmp.Name())
	n, err := io.Copy(tmp, io.LimitReader(zr, maxDatabaseBytes+1))
	if cerr := tmp.Close(); err == nil {
		err = cerr
	}
	if err != nil {
		return "", fmt.Errorf("download: %w", err)
	}
	if n > maxDatabaseBytes {
		return "", errors.New("the download is larger than any database kimmi expects")
	}
	// Opened once before it is kept, so a broken file never replaces a good one.
	db, err := maxminddb.Open(tmp.Name())
	if err != nil {
		return "", fmt.Errorf("the download is not a database: %w", err)
	}
	db.Close()
	final := r.file(level, release)
	if err := os.Rename(tmp.Name(), final); err != nil {
		return "", err
	}
	return final, nil
}
