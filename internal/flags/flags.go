// Package flags decides which feature flags a visitor gets. The decision
// depends only on the flag and on who asks, so the browser, a backend and
// every node give the same answer without storing anything.
package flags

import (
	"crypto/sha256"
	"encoding/binary"
	"fmt"
	"strconv"
	"strings"

	"github.com/dimmihq/kimmi/internal/settings"
)

// Evaluate returns every flag of the project for one visitor: false, true,
// or the key of the variant they are in. id is whatever names the visitor
// for good (the id given to identify, else the anonymous id); traits are
// what identify was given. A visitor without an id only gets flags that
// are rolled out to everyone.
func Evaluate(list []settings.Flag, id string, traits map[string]any) map[string]any {
	out := make(map[string]any, len(list))
	for _, f := range list {
		out[f.Key] = one(f, id, traits)
	}
	return out
}

func one(f settings.Flag, id string, traits map[string]any) any {
	if !f.Enabled {
		return false
	}
	for _, c := range f.Conditions {
		if !matches(c, id, traits) {
			return false
		}
	}
	if f.Rollout < 100 && (id == "" || bucket(f.Key, "rollout", id) >= f.Rollout*100) {
		return false
	}
	if len(f.Variants) == 0 {
		return true
	}
	// Each variant owns a stretch of 0..9999 as wide as its share.
	at, upTo := bucket(f.Key, "variant", id), 0
	for _, v := range f.Variants {
		if upTo += v.Weight * 100; at < upTo {
			return v.Key
		}
	}
	return f.Variants[len(f.Variants)-1].Key
}

// bucket places id on 0..9999 for one purpose of one flag, so a visitor's
// place in a rollout says nothing about their variant, or about other flags.
func bucket(key, purpose, id string) int {
	sum := sha256.Sum256([]byte(key + "\x00" + purpose + "\x00" + id))
	return int(binary.BigEndian.Uint32(sum[:4]) % 10000)
}

func text(v any) (string, bool) {
	switch t := v.(type) {
	case string:
		return t, true
	case float64:
		return strconv.FormatFloat(t, 'f', -1, 64), true
	case bool:
		return strconv.FormatBool(t), true
	case nil:
		return "", false
	}
	return fmt.Sprint(v), true
}

func matches(c settings.Condition, id string, traits map[string]any) bool {
	got, ok := "", false
	if c.Prop == "id" {
		got, ok = id, id != ""
	} else if v, has := traits[c.Prop]; has {
		got, ok = text(v)
	}
	got, want := strings.ToLower(got), strings.ToLower(c.Value)
	switch c.Op {
	case "is":
		return ok && got == want
	case "is_not":
		return !ok || got != want
	case "contains":
		return ok && strings.Contains(got, want)
	case "starts_with":
		return ok && strings.HasPrefix(got, want)
	case "ends_with":
		return ok && strings.HasSuffix(got, want)
	}
	return false
}
