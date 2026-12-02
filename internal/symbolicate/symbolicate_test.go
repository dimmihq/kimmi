package symbolicate

import (
	"context"
	"testing"

	"github.com/dimmihq/kimmi/internal/store"
)

// A map of one generated line: column 0 is src/cart.ts 2:2 (name
// "applyCoupon"), column 10 is src/cart.ts 3:4.
const cartMap = `{"version":3,"file":"app-4f2a.js","sources":["../src/cart.ts"],"names":["applyCoupon"],
"sourcesContent":["export function applyCoupon(code) {\n  if (!code) {\n    throw new Error('No coupon');\n  }\n}\n"],
"mappings":"AACEA,UACE"}`

type maps struct {
	list []store.SourceMap
	data map[string][]byte
}

func (m maps) FindSourceMaps(_ context.Context, _, base string) ([]store.SourceMap, error) {
	var out []store.SourceMap
	for _, s := range m.list {
		if s.Name == base || len(s.Name) > len(base) && s.Name[len(s.Name)-len(base)-1:] == "/"+base {
			out = append(out, s)
		}
	}
	return out, nil
}

func (m maps) SourceMapData(_ context.Context, _, id string) ([]byte, error) {
	return m.data[id], nil
}

func TestParse(t *testing.T) {
	frames := Parse(`TypeError: x is not a function
    at applyCoupon (https://shop.acme.dev/assets/app-4f2a.js:1:11)
    at async https://shop.acme.dev/assets/app-4f2a.js:1:1
    at new Cart (https://shop.acme.dev/assets/vendor.js?v=2:9:120)`)
	if len(frames) != 3 {
		t.Fatalf("got %d frames: %+v", len(frames), frames)
	}
	if f := frames[0]; f.Function != "applyCoupon" || f.File != "https://shop.acme.dev/assets/app-4f2a.js" || f.Line != 1 || f.Column != 11 {
		t.Errorf("first frame: %+v", f)
	}
	if f := frames[1]; f.Function != "" || f.Line != 1 || f.Column != 1 {
		t.Errorf("second frame: %+v", f)
	}
	gecko := Parse("applyCoupon@https://shop.acme.dev/assets/app-4f2a.js:1:11\n@https://shop.acme.dev/assets/app-4f2a.js:1:1")
	if len(gecko) != 2 || gecko[0].Function != "applyCoupon" || gecko[0].Column != 11 || gecko[1].Function != "" {
		t.Errorf("gecko frames: %+v", gecko)
	}
}

func TestResolve(t *testing.T) {
	if err := Check([]byte(cartMap)); err != nil {
		t.Fatal(err)
	}
	if Check([]byte("not a map")) == nil {
		t.Fatal("garbage passed as a source map")
	}
	r := &Resolver{Maps: maps{
		list: []store.SourceMap{{ID: "old", Release: "v1", Name: "assets/app-4f2a.js", CreatedAt: 1}, {ID: "new", Release: "v2", Name: "assets/app-4f2a.js", CreatedAt: 2}},
		data: map[string][]byte{"old": Pack([]byte(`{"version":3,"sources":["old.ts"],"names":[],"mappings":"AAAA"}`)), "new": Pack([]byte(cartMap))},
	}}
	stack := "Error: No coupon\n    at t (https://shop.acme.dev/assets/app-4f2a.js:1:11)\n    at https://shop.acme.dev/assets/other.js:1:1"
	// The frame that calls names the function it calls.
	nested := r.Resolve(context.Background(), "p", "v2", "Error: x\n    at t (https://shop.acme.dev/assets/app-4f2a.js:1:11)\n    at n (https://shop.acme.dev/assets/app-4f2a.js:1:1)")
	if nested[0].Function != "applyCoupon" || nested[1].Function != "n" {
		t.Errorf("names: %q called by %q", nested[0].Function, nested[1].Function)
	}
	frames := r.Resolve(context.Background(), "p", "v2", stack)
	if len(frames) != 2 {
		t.Fatalf("got %d frames", len(frames))
	}
	f := frames[0]
	if !f.Mapped || f.Source != "src/cart.ts" || f.SourceLine != 3 || f.SourceColumn != 5 {
		t.Errorf("mapped frame: %+v", f)
	}
	if len(f.Code) < 5 || f.Code[2].N != 3 || f.Code[2].Text != "    throw new Error('No coupon');" {
		t.Errorf("code around the frame: %+v", f.Code)
	}
	if frames[1].Mapped {
		t.Errorf("a file without a map was mapped: %+v", frames[1])
	}
	// The release of the error picks the map; without one the newest wins.
	if got := r.Resolve(context.Background(), "p", "v1", stack)[0]; got.Source != "old.ts" {
		t.Errorf("release v1 resolved to %q", got.Source)
	}
	if got := r.Resolve(context.Background(), "p", "", stack)[0]; got.Source != "src/cart.ts" {
		t.Errorf("no release resolved to %q", got.Source)
	}
}
