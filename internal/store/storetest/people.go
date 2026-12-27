package storetest

import (
	"fmt"
	"testing"

	"github.com/dimmihq/kimmi/internal/store"
)

func identify(t *testing.T, s store.Store, p store.Project, sid, anon, external, traits string, at int64) {
	t.Helper()
	b := batch(p, sid, anon, 0, at)
	b.ExternalID, b.Traits = external, []byte(traits)
	must(t, s.ApplyFlush(ctx, []store.IngestBlock{b}, at))
}

func userOf(t *testing.T, r store.Users, id string) store.ProductUser {
	t.Helper()
	for _, u := range r.Items {
		if u.ID == id {
			return u
		}
	}
	t.Fatalf("no user %s in %+v", id, r.Items)
	return store.ProductUser{}
}

func testUsers(t *testing.T, s store.Store) {
	org, _ := seedOrg(t, s)
	p := seedProject(t, s, org.ID, "app")
	other := seedProject(t, s, org.ID, "other")
	q := store.UsersQuery{ProjectID: p.ID, From: base, To: base + 2*day, PrevFrom: base - 2*day, Limit: 100}

	// Ada came from a search, signed up on the second visit and got to work.
	first := hit(p, "a1", "ada", base+hour, pageEv(0, "/pricing"))
	first.Referrer, first.Channel, first.UTMCampaign = "google.com", "Search", "launch"
	apply(t, s, first,
		hit(p, "a2", "ada", base+5*hour, pageEv(0, "/signup"), track(base+5*hour+minute, store.SignupEvent, "", 0),
			track(base+6*hour, "reply_sent", "", 0), track(base+6*hour, "reply_sent", "", 0), track(base+6*hour, "$outbound", "", 0),
			track(base+6*hour, "agent_published", "", 0)))
	identify(t, s, p, "sess-a", "ada", "ws_1:usr_a", `{"userId":"usr_a","workspaceName":"Acme"}`, base+5*hour)
	// Her second workspace, on her phone, is the same person.
	identify(t, s, p, "sess-a2", "ada-phone", "ws_2:usr_a", `{"userId":"usr_a","workspaceName":"Bolt"}`, base+7*hour)

	// Ben signed up long before kimmi first saw him: his visit is not his origin.
	apply(t, s, hit(p, "b1", "ben", base+hour, pageEv(0, "/app")))
	identify(t, s, p, "sess-b", "ben", "ws_3:usr_b", `{"userId":"usr_b"}`, base+hour)

	// Cy's browser says it only through the event; Di is only in the backend's list.
	apply(t, s, hit(p, "c1", "cy", base+day, track(0, store.SignupEvent, `{"source":"t.co","channel":"Social","landing":"/agents"}`, 0)))
	identify(t, s, p, "sess-c", "cy", "ws_4:usr_c", `{"userId":"usr_c"}`, base+day)
	must(t, s.PutPeople(ctx, []store.Person{
		{OrgID: org.ID, ProjectID: p.ID, ExternalID: "ws_3:usr_b", Traits: `{"userId":"usr_b","workspaceName":"Cargo"}`, SignedUpAt: base - day},
		{OrgID: org.ID, ProjectID: p.ID, ExternalID: "ws_5:usr_d", Traits: `{"userId":"usr_d","workspaceName":"Dune"}`, SignedUpAt: base + 2*hour},
	}, base))
	// Eve signed up long ago and only passed by the sign-up page again.
	apply(t, s, hit(p, "e1", "eve", base+day, track(0, store.SignupEvent, `{"source":"bing.com"}`, 0)))
	identify(t, s, p, "sess-e", "eve", "ws_6:usr_e", `{"userId":"usr_e","signedUpAt":"2001-01-01T00:00:00Z"}`, base+day)
	// Anonymous visitors and other projects are not users of this one.
	apply(t, s, hit(p, "x1", "stranger", base+hour, pageEv(0, "/")))
	identify(t, s, other, "sess-o", "ada", "ws_9:usr_z", `{}`, base+hour)

	r, err := s.Users(ctx, q)
	must(t, err)
	eq(t, "users", r.Total, 5)
	eq(t, "sign-ups", r.Signups, 3)
	eq(t, "sign-ups before", r.Previous, 1)
	eq(t, "active", r.Active, 4)
	eq(t, "only signed up", r.Idle, 2)
	eq(t, "days", len(r.Days), 2)
	eq(t, "first day", r.Days[0].Signups, 2)
	eq(t, "sources", fmt.Sprint(r.Sources), "[{Unknown 1} {google.com 1} {t.co 1}]")
	eq(t, "campaigns", fmt.Sprint(r.Campaigns), "[{launch 1}]")
	eq(t, "latest sign-up first", r.Items[0].ID, "usr_c")

	ada := userOf(t, r, "usr_a")
	eq(t, "accounts", fmt.Sprint(ada.Accounts), "[Acme Bolt]")
	eq(t, "origin", *ada.Origin, store.Origin{Source: "google.com", Channel: "Search", Campaign: "launch", Landing: "/pricing", At: base + hour})
	eq(t, "signed up at", ada.SignedUpAt, base+5*hour+minute)
	eq(t, "signed up on", ada.SignupPath, "/")
	eq(t, "actions", ada.Actions, 3)
	eq(t, "top action", ada.TopActions[0], store.NameCount{Name: "reply_sent", Count: 2})
	eq(t, "visits", ada.Visits, 2)
	ben := userOf(t, r, "usr_b")
	eq(t, "ben's origin is unknown", ben.Origin == nil, true)
	eq(t, "ben signed up", ben.SignedUpAt, base-day)
	eq(t, "cy's origin", userOf(t, r, "usr_c").Origin.Source, "t.co")
	eve := userOf(t, r, "usr_e")
	eq(t, "eve's origin is unknown", eve.Origin == nil && eve.SignupPath == "", true)
	eq(t, "di has no browser", userOf(t, r, "usr_d").VisitorID, "")

	origin, journey, err := s.Journey(ctx, p.ID, "ada", 3)
	must(t, err)
	eq(t, "journey origin", origin.Source, "google.com")
	eq(t, "journey", len(journey), 3)
	eq(t, "journey is newest first", journey[0].Ts, base+6*hour)

	// The source outlives the visit that told it, for people and not for strangers.
	_, err = s.DeleteAnalyticsBefore(ctx, p.ID, base+4*hour)
	must(t, err)
	r, err = s.Users(ctx, q)
	must(t, err)
	eq(t, "kept origin", userOf(t, r, "usr_a").Origin.Source, "google.com")
	origin, _, err = s.Journey(ctx, p.ID, "stranger", 3)
	must(t, err)
	eq(t, "a stranger's origin", origin == nil, true)

	// So does what the sign-up event told.
	_, err = s.DeleteAnalyticsBefore(ctx, p.ID, base+day+hour)
	must(t, err)
	r, err = s.Users(ctx, q)
	must(t, err)
	eq(t, "kept told origin", *userOf(t, r, "usr_c").Origin, store.Origin{Source: "t.co", Channel: "Social", Landing: "/agents", At: base + day})
	eq(t, "kept sign-up date", userOf(t, r, "usr_c").SignedUpAt, base+day)

	// Erasing someone forgets what the backend said and where they came from.
	must(t, s.DeletePeople(ctx, p.ID, "ws_5:usr_d", false))
	must(t, s.DeletePeople(ctx, p.ID, "ws_3:", true))
	found, err := s.FindVisitors(ctx, p.ID, "ws_1:usr_a")
	must(t, err)
	must(t, s.DeleteVisitor(ctx, p.ID, found[0], base+2*day))
	origin, _, err = s.Journey(ctx, p.ID, "ada", 3)
	must(t, err)
	eq(t, "an erased origin", origin == nil, true)
	r, err = s.Users(ctx, q)
	must(t, err)
	eq(t, "users left", r.Total, 4) // Ada's phone, Ben's browser, Cy and Eve
}
