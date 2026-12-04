package game

import "encoding/json"

// Shadow only the large collection; normal JSON encoding still handles every
// other model field, including escaping, optional fields and future additions.
type roomMetadata struct {
	*roomFields
	Players []struct{} `json:"players,omitempty"`
}
type playerMetadata struct {
	*playerFields
	Frames []struct{} `json:"frames,omitempty"`
}

// marshalStoredRoom writes immutable cached frame JSON directly. json.Marshal
// otherwise scans/compacts each MarshalJSON result on every room commit. Cached
// bytes originate only in cacheFrame (json.Marshal) or decodeOwnedRoom (complete
// document validation). Public/external decoders retain their copying rules.
// JSON fields and values are unchanged; object key order is not a contract.
func marshalStoredRoom(r *Room) ([]byte, error) {
	meta, err := json.Marshal(roomMetadata{roomFields: (*roomFields)(r)})
	if err != nil {
		return nil, err
	}
	// Size the output before copying history. Repeatedly growing from the
	// small metadata header would trade JSON scans for large buffer copies.
	players := make([][]byte, len(r.Players))
	size := len(meta) + len(`,"players":[]`)
	for i, p := range r.Players {
		if p == nil {
			size += len("null,")
			continue
		}
		players[i], err = json.Marshal(playerMetadata{playerFields: (*playerFields)(p)})
		if err != nil {
			return nil, err
		}
		size += len(players[i]) + len(`,"frames":[],`)
		for _, f := range p.Frames {
			size += len(f.encoded) + 1
		}
	}
	out := make([]byte, 0, size)
	out = append(out, meta[:len(meta)-1]...)
	out = append(out, `,"players":`...)
	if r.Players == nil {
		return append(out, "null}"...), nil
	}
	out = append(out, '[')
	for i, p := range r.Players {
		if i > 0 {
			out = append(out, ',')
		}
		if p == nil {
			out = append(out, "null"...)
			continue
		}
		out = append(out, players[i][:len(players[i])-1]...)
		out = append(out, `,"frames":`...)
		if p.Frames == nil {
			out = append(out, "null}"...)
			continue
		}
		out = append(out, '[')
		for j, f := range p.Frames {
			if j > 0 {
				out = append(out, ',')
			}
			wire := f.encoded
			if wire == nil {
				wire, err = json.Marshal(frameFields(f))
				if err != nil {
					return nil, err
				}
			}
			out = append(out, wire...)
		}
		out = append(out, ']', '}')
	}
	return append(out, ']', '}'), nil
}
