package replay

import "encoding/json"

// rrweb event types.
const (
	typeDOMContentLoaded = 0
	typeLoad             = 1
	typeFullSnapshot     = 2
	typeIncremental      = 3
	typeMeta             = 4
	typeCustom           = 5
)

// PublicEvent is the ArrayWriter filter of a public link: what someone
// without an account may receive of a recording. It is an allow-list. The
// events rrweb needs to play the page pass as they are; of kimmi's own
// events `navigate` passes, and for a native app's recording `frame`, `touch`
// and `screen`, each rebuilt from the fields the public page shows. Console, network, error, rage-click, dead-click, identify and
// track events, plugin events and anything unknown are left out.
func PublicEvent(e []byte) ([]byte, bool) {
	var head struct {
		Type      *int  `json:"type"`
		Timestamp int64 `json:"timestamp"`
	}
	if json.Unmarshal(e, &head) != nil || head.Type == nil {
		return nil, false
	}
	switch *head.Type {
	case typeDOMContentLoaded, typeLoad, typeFullSnapshot, typeIncremental, typeMeta:
		return e, true
	case typeCustom:
		var custom struct {
			Data struct {
				Tag     string          `json:"tag"`
				Payload json.RawMessage `json:"payload"`
			} `json:"data"`
		}
		if json.Unmarshal(e, &custom) != nil {
			return nil, false
		}
		// Each allowed event is rebuilt from the fields its page shows: a
		// field added to an event later does not leak through a link.
		var payload any
		switch custom.Data.Tag {
		case "navigate":
			payload = &struct {
				Href  string `json:"href"`
				Path  string `json:"path"`
				Title string `json:"title"`
			}{}
		case "frame":
			// A native app's screen, masked on the device before it was sent.
			payload = &struct {
				W      int    `json:"w"`
				H      int    `json:"h"`
				Format string `json:"format"`
				Data   string `json:"data"`
			}{}
		case "touch":
			payload = &struct {
				X     float64 `json:"x"`
				Y     float64 `json:"y"`
				Phase string  `json:"phase"`
			}{}
		case "screen":
			payload = &struct {
				Name string `json:"name"`
				Path string `json:"path"`
			}{}
		default:
			return nil, false
		}
		if json.Unmarshal(custom.Data.Payload, payload) != nil {
			return nil, false
		}
		type data struct {
			Tag     string `json:"tag"`
			Payload any    `json:"payload"`
		}
		out, err := json.Marshal(struct {
			Type      int   `json:"type"`
			Timestamp int64 `json:"timestamp"`
			Data      data  `json:"data"`
		}{typeCustom, head.Timestamp, data{custom.Data.Tag, payload}})
		return out, err == nil
	}
	return nil, false
}
