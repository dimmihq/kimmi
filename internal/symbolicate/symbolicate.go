// Package symbolicate turns the stack trace of minified JavaScript back
// into the source it was built from, with the source maps a project uploads.
package symbolicate

import (
	"bytes"
	"compress/gzip"
	"context"
	"io"
	"net/url"
	"path"
	"regexp"
	"strconv"
	"strings"
	"sync"

	"github.com/go-sourcemap/sourcemap"

	"github.com/dimmihq/kimmi/internal/store"
)

// MaxMapBytes is the largest source map accepted, before compression.
const MaxMapBytes = 64 << 20

// Frame is one line of a stack trace.
type Frame struct {
	// Raw is the line as the browser wrote it.
	Raw      string `json:"raw"`
	Function string `json:"function"`
	// File, Line and Column say where in the shipped JavaScript.
	File   string `json:"file"`
	Line   int    `json:"line"`
	Column int    `json:"column"`
	// Source, SourceLine and SourceColumn say where in the original code,
	// when a source map covers the file; Code is the lines around it when
	// the map carries the source.
	Mapped       bool       `json:"mapped"`
	Source       string     `json:"source"`
	SourceLine   int        `json:"sourceLine"`
	SourceColumn int        `json:"sourceColumn"`
	Code         []CodeLine `json:"code,omitempty"`
}

// CodeLine is one line of original source.
type CodeLine struct {
	N    int    `json:"n"`
	Text string `json:"text"`
}

var (
	// "at fn (https://site/app.js:1:23)", "at https://site/app.js:1:23", "at async fn (...)"
	chromeFrame = regexp.MustCompile(`^at (?:async )?(?:(.+?) \()?(.+?):(\d+):(\d+)\)?$`)
	// "fn@https://site/app.js:1:23", "@https://site/app.js:1:23"
	geckoFrame = regexp.MustCompile(`^(.*?)@(.+?):(\d+):(\d+)$`)
)

// Parse reads the frames of a stack trace as Chrome, Firefox or Safari
// write it. Lines that are not frames (the message) are left out.
func Parse(stack string) []Frame {
	var out []Frame
	for _, line := range strings.Split(stack, "\n") {
		line = strings.TrimSpace(line)
		m := chromeFrame.FindStringSubmatch(line)
		if m == nil {
			m = geckoFrame.FindStringSubmatch(line)
		}
		if m == nil {
			continue
		}
		f := Frame{Raw: line, Function: m[1], File: m[2]}
		f.Line, _ = strconv.Atoi(m[3])
		f.Column, _ = strconv.Atoi(m[4])
		out = append(out, f)
		if len(out) == 50 {
			break
		}
	}
	return out
}

// Maps is the part of the store the resolver reads.
type Maps interface {
	FindSourceMaps(ctx context.Context, projectID, base string) ([]store.SourceMap, error)
	SourceMapData(ctx context.Context, projectID, id string) ([]byte, error)
}

// Resolver maps frames with a project's source maps. It keeps the last few
// parsed maps, since the frames of one error mostly share a file.
type Resolver struct {
	Maps Maps

	mu     sync.Mutex
	cached []cachedMap
}

type cachedMap struct {
	id        string
	createdAt int64
	consumer  *sourcemap.Consumer // nil: the stored map could not be read
}

const cacheSize = 4

// filePath is the path of a frame's file: its URL without host and query.
func filePath(file string) string {
	if u, err := url.Parse(file); err == nil && u.Path != "" {
		return u.Path
	}
	if i := strings.IndexAny(file, "?#"); i >= 0 {
		file = file[:i]
	}
	return file
}

// best picks the map of a file: one uploaded for the release the error
// happened in wins, then the one whose name shares the longest tail with
// the file's path, then the newest.
func best(maps []store.SourceMap, file, release string) (store.SourceMap, bool) {
	var pick store.SourceMap
	score := -1
	for _, m := range maps {
		s := tail(m.Name, file)
		if s == 0 {
			continue
		}
		if release != "" && m.Release == release {
			s += 1000
		}
		if s > score || (s == score && m.CreatedAt > pick.CreatedAt) {
			pick, score = m, s
		}
	}
	return pick, score >= 0
}

// tail counts the path segments two paths share from the end.
func tail(a, b string) int {
	as, bs := strings.Split(strings.Trim(a, "/"), "/"), strings.Split(strings.Trim(b, "/"), "/")
	n := 0
	for n < len(as) && n < len(bs) && as[len(as)-1-n] == bs[len(bs)-1-n] {
		n++
	}
	return n
}

func (r *Resolver) consumer(ctx context.Context, projectID string, m store.SourceMap) *sourcemap.Consumer {
	r.mu.Lock()
	for _, c := range r.cached {
		if c.id == m.ID && c.createdAt == m.CreatedAt {
			r.mu.Unlock()
			return c.consumer
		}
	}
	r.mu.Unlock()
	var consumer *sourcemap.Consumer
	if stored, err := r.Maps.SourceMapData(ctx, projectID, m.ID); err == nil {
		if raw, err := Unpack(stored); err == nil {
			consumer, _ = sourcemap.Parse("", raw)
		}
	}
	r.mu.Lock()
	r.cached = append([]cachedMap{{m.ID, m.CreatedAt, consumer}}, r.cached...)
	if len(r.cached) > cacheSize {
		r.cached = r.cached[:cacheSize]
	}
	r.mu.Unlock()
	return consumer
}

// Resolve parses a stack and maps every frame a source map covers.
func (r *Resolver) Resolve(ctx context.Context, projectID, release, stack string) []Frame {
	frames := Parse(stack)
	called := make([]string, len(frames))
	found := map[string][]store.SourceMap{}
	for i := range frames {
		f := &frames[i]
		file := filePath(f.File)
		base := path.Base(file)
		maps, ok := found[base]
		if !ok {
			maps, _ = r.Maps.FindSourceMaps(ctx, projectID, base)
			found[base] = maps
		}
		m, ok := best(maps, file, release)
		if !ok {
			continue
		}
		c := r.consumer(ctx, projectID, m)
		if c == nil {
			continue
		}
		// Browsers count columns from 1, source maps from 0.
		source, name, line, column, ok := c.Source(f.Line, max(f.Column-1, 0))
		if !ok {
			continue
		}
		f.Mapped, f.Source, f.SourceLine, f.SourceColumn = true, cleanSource(source), line, column+1
		called[i] = name
		f.Code = around(c.SourceContent(source), line, 3)
	}
	// A map names what stands at a position, and at a call site that is the
	// function being called: the frame above. So each frame takes its name
	// from the frame that called it, and keeps the browser's own otherwise.
	for i := range frames {
		if i+1 < len(frames) && called[i+1] != "" {
			frames[i].Function = called[i+1]
		}
	}
	return frames
}

// cleanSource drops what bundlers put in front of a source path.
func cleanSource(s string) string {
	for _, prefix := range []string{"webpack://", "file://"} {
		s = strings.TrimPrefix(s, prefix)
	}
	for strings.HasPrefix(s, "../") || strings.HasPrefix(s, "./") || strings.HasPrefix(s, "/") {
		s = s[strings.Index(s, "/")+1:]
	}
	return s
}

// around returns the lines of content within n of line (1-based).
func around(content string, line, n int) []CodeLine {
	if content == "" || line < 1 {
		return nil
	}
	lines := strings.Split(content, "\n")
	if line > len(lines) {
		return nil
	}
	var out []CodeLine
	for i := max(line-n, 1); i <= min(line+n, len(lines)); i++ {
		text := strings.TrimRight(lines[i-1], "\r")
		if len(text) > 300 {
			text = text[:300]
		}
		out = append(out, CodeLine{N: i, Text: text})
	}
	return out
}

// Check reports whether raw is a source map kimmi can read.
func Check(raw []byte) error {
	_, err := sourcemap.Parse("", raw)
	return err
}

// Pack compresses a map for storage; Unpack reverses it.
func Pack(raw []byte) []byte {
	var b bytes.Buffer
	w, _ := gzip.NewWriterLevel(&b, gzip.BestSpeed)
	_, _ = w.Write(raw)
	_ = w.Close()
	return b.Bytes()
}

func Unpack(stored []byte) ([]byte, error) {
	zr, err := gzip.NewReader(bytes.NewReader(stored))
	if err != nil {
		return nil, err
	}
	return io.ReadAll(io.LimitReader(zr, MaxMapBytes))
}
