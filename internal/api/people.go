package api

import (
	"encoding/json"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/dimmihq/kimmi/internal/store"
)

// maxPeople is the most people one request may carry.
const maxPeople = 500

// putPeople stores a backend's own list of its users, so the users report
// counts everyone and knows when each signed up, whatever their browser
// let through. Sending someone again replaces what was known of them.
func (a *API) putPeople(w http.ResponseWriter, r *http.Request, _ *principal, proj store.Project) {
	var in struct {
		People []struct {
			ID         string          `json:"id"`
			Traits     json.RawMessage `json:"traits"`
			SignedUpAt int64           `json:"signedUpAt"`
		} `json:"people"`
	}
	if err := decode(r, &in); err != nil {
		a.fail(w, r, err)
		return
	}
	if len(in.People) == 0 || len(in.People) > maxPeople {
		a.fail(w, r, invalid("Send 1 to 500 people", map[string]string{"people": "1 to 500 people"}))
		return
	}
	// One statement cannot write a row twice, so the last of a repeated id wins.
	at := map[string]int{}
	people := make([]store.Person, 0, len(in.People))
	for i, p := range in.People {
		field := "people." + strconv.Itoa(i)
		p.ID = strings.TrimSpace(p.ID)
		if p.ID == "" || len(p.ID) > 200 {
			a.fail(w, r, invalid("Every person needs an id of at most 200 characters", map[string]string{field + ".id": "Required, at most 200 characters"}))
			return
		}
		if p.SignedUpAt < 0 {
			a.fail(w, r, invalid("signedUpAt is a time in milliseconds", map[string]string{field + ".signedUpAt": "Milliseconds since 1970"}))
			return
		}
		var traits map[string]any
		if len(p.Traits) > 4096 || (len(p.Traits) > 0 && json.Unmarshal(p.Traits, &traits) != nil) {
			a.fail(w, r, invalid("traits must be a JSON object of at most 4 KB", map[string]string{field + ".traits": "A JSON object of at most 4 KB"}))
			return
		}
		person := store.Person{OrgID: proj.OrgID, ProjectID: proj.ID, ExternalID: p.ID, Traits: string(p.Traits), SignedUpAt: p.SignedUpAt}
		if j, seen := at[p.ID]; seen {
			people[j] = person
			continue
		}
		at[p.ID] = len(people)
		people = append(people, person)
	}
	if err := a.Store.PutPeople(r.Context(), people, time.Now().UnixMilli()); err != nil {
		a.fail(w, r, err)
		return
	}
	writeJSON(w, http.StatusAccepted, map[string]int{"accepted": len(people)})
}

func (a *API) users(w http.ResponseWriter, r *http.Request, _ *principal, proj store.Project) {
	q := analyticsQuery(r, proj)
	v, err := a.Store.Users(r.Context(), store.UsersQuery{ProjectID: proj.ID, From: q.From, To: q.To, PrevFrom: q.PrevFrom,
		DayOffsetMs: q.DayOffsetMs, Limit: 500})
	answer(a, w, r, v, err)
}
