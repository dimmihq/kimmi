package store

// SignupEvent is the tracked event that marks the moment someone signed
// up. Its props may say where they came from (source, channel, campaign,
// landing), for a site that starts kimmi only after the sign-up.
const SignupEvent = "signed_up"

// Person is someone a backend told kimmi about: a user of the product,
// whether or not a browser ever named them.
type Person struct {
	OrgID, ProjectID string
	// ExternalID is the id the site gives identify.
	ExternalID string
	// Traits is a JSON object, or empty.
	Traits string
	// SignedUpAt is when they signed up, 0 when the backend did not say.
	SignedUpAt int64
}

// UsersQuery asks for a project's users and the sign-ups in From..To,
// against those in PrevFrom..From.
type UsersQuery struct {
	ProjectID          string
	From, To, PrevFrom int64
	DayOffsetMs        int64
	Limit              int
}

// Origin is where someone came from: their first visit, when it began
// before they signed up.
type Origin struct {
	// Source is the referrer's host or the utm_source, or "Direct".
	Source   string `json:"source"`
	Channel  string `json:"channel"`
	Campaign string `json:"campaign"`
	// Landing is the first page they opened.
	Landing string `json:"landing"`
	At      int64  `json:"at"`
}

// ProductUser is one identified person, with every browser they used.
type ProductUser struct {
	ID string `json:"id"`
	// VisitorID is the browser they used last; empty when kimmi only
	// knows them from the backend.
	VisitorID string `json:"visitorId"`
	Name      string `json:"name"`
	Email     string `json:"email"`
	// Accounts are the companies or workspaces they belong to.
	Accounts   []string `json:"accounts"`
	SignedUpAt int64    `json:"signedUpAt"`
	// Exact is false when nobody said when they signed up, and SignedUpAt
	// is when kimmi first saw them.
	Exact bool `json:"exact"`
	// SignupPath is the page they signed up on, when the event said so.
	SignupPath string `json:"signupPath"`
	// Origin is nil when kimmi was not there before they signed up.
	Origin      *Origin `json:"origin"`
	Country     string  `json:"country"`
	CountryCode string  `json:"countryCode"`
	LastSeen    int64   `json:"lastSeen"`
	Visits      int     `json:"visits"`
	// Actions counts the tracked events after the sign-up itself.
	Actions int `json:"actions"`
	// TopActions are the events they did most.
	TopActions []NameCount `json:"topActions"`
}

// SignupDay counts one day's sign-ups.
type SignupDay struct {
	Date    string `json:"date"`
	Signups int    `json:"signups"`
}

// Users is the report on a project's users.
type Users struct {
	Total    int `json:"total"`
	Signups  int `json:"signups"`
	Previous int `json:"previous"`
	// Active is how many users visited in the window.
	Active int `json:"active"`
	// Idle is how many of the window's sign-ups did nothing after it.
	Idle      int         `json:"idle"`
	Days      []SignupDay `json:"days"`
	Sources   []NameCount `json:"sources"`
	Channels  []NameCount `json:"channels"`
	Campaigns []NameCount `json:"campaigns"`
	Landings  []NameCount `json:"landings"`
	Countries []NameCount `json:"countries"`
	// Items are the users, latest sign-up first, at most Limit.
	Items []ProductUser `json:"items"`
}

// JourneyEvent is one page view or tracked event of a visitor.
type JourneyEvent struct {
	Ts      int64  `json:"ts"`
	Kind    string `json:"kind"`
	Name    string `json:"name"`
	Path    string `json:"path"`
	Label   string `json:"label"`
	Props   string `json:"props"`
	VisitID string `json:"visitId"`
}
