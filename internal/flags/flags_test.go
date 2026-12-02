package flags

import (
	"strconv"
	"testing"

	"github.com/dimmihq/kimmi/internal/settings"
)

func TestEvaluate(t *testing.T) {
	list := []settings.Flag{
		{Key: "off", Enabled: false, Rollout: 100},
		{Key: "everyone", Enabled: true, Rollout: 100},
		{Key: "nobody", Enabled: true, Rollout: 0},
		{Key: "staff", Enabled: true, Rollout: 100, Conditions: []settings.Condition{{Prop: "email", Op: "ends_with", Value: "@Acme.dev"}}},
		{Key: "not-free", Enabled: true, Rollout: 100, Conditions: []settings.Condition{{Prop: "plan", Op: "is_not", Value: "free"}}},
		{Key: "one-user", Enabled: true, Rollout: 100, Conditions: []settings.Condition{{Prop: "id", Op: "is", Value: "user-1"}}},
	}
	got := Evaluate(list, "user-1", map[string]any{"email": "ada@acme.dev", "plan": "pro"})
	for key, want := range map[string]any{"off": false, "everyone": true, "nobody": false, "staff": true, "not-free": true, "one-user": true} {
		if got[key] != want {
			t.Errorf("%s = %v, want %v", key, got[key], want)
		}
	}
	got = Evaluate(list, "user-2", map[string]any{"email": "bob@other.io", "plan": "free"})
	for key, want := range map[string]any{"staff": false, "not-free": false, "one-user": false, "everyone": true} {
		if got[key] != want {
			t.Errorf("%s = %v, want %v", key, got[key], want)
		}
	}
	// Nobody to name: only what everyone gets.
	got = Evaluate([]settings.Flag{{Key: "half", Enabled: true, Rollout: 50}, {Key: "all", Enabled: true, Rollout: 100}}, "", nil)
	if got["half"] != false || got["all"] != true {
		t.Errorf("without an id: %v", got)
	}
}

func TestRolloutAndVariants(t *testing.T) {
	half := []settings.Flag{{Key: "half", Enabled: true, Rollout: 30}}
	split := []settings.Flag{{Key: "split", Enabled: true, Rollout: 100, Variants: []settings.Variant{{Key: "control", Weight: 50}, {Key: "test", Weight: 50}}}}
	on, arms := 0, map[any]int{}
	const n = 20000
	for i := range n {
		id := "visitor-" + strconv.Itoa(i)
		a := Evaluate(half, id, nil)["half"]
		if a != Evaluate(half, id, nil)["half"] {
			t.Fatalf("%s: the answer changed between two calls", id)
		}
		if a == true {
			on++
		}
		arms[Evaluate(split, id, nil)["split"]]++
	}
	if share := float64(on) / n; share < 0.28 || share > 0.32 {
		t.Errorf("a 30%% rollout reached %.1f%%", share*100)
	}
	if c := float64(arms["control"]) / n; c < 0.48 || c > 0.52 || arms["control"]+arms["test"] != n {
		t.Errorf("a 50/50 split gave %v", arms)
	}
	// Raising a rollout keeps everyone who already had the flag.
	more := []settings.Flag{{Key: "half", Enabled: true, Rollout: 60}}
	for i := range 2000 {
		id := "visitor-" + strconv.Itoa(i)
		if Evaluate(half, id, nil)["half"] == true && Evaluate(more, id, nil)["half"] != true {
			t.Fatalf("%s lost the flag when the rollout grew", id)
		}
	}
}
