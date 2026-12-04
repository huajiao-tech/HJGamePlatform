package game

import (
	"bytes"
	"encoding/json"
	"strconv"
)

// Historical frames are immutable after their transaction assigns event IDs.
// Retain their canonical wire bytes; only selected delivery frames need fruits
// and events decoded. This cache lives in the existing JSON shape, not a DB schema.
type frameFields PresentationFrame

func (f *PresentationFrame) UnmarshalJSON(data []byte) error {
	return f.readJSON(bytes.Clone(data))
}

// readJSON retains a slice of a document owned by this room.
func (f *PresentationFrame) readJSON(data []byte) error {
	// Stored frames have a canonical sequence/ticks prefix. Keep the fallback
	// metadata allocation inside its branch so canonical frames allocate none.
	sequence, ticks, canonical := frameHeader(data)
	if !canonical {
		var meta struct {
			Sequence uint64 `json:"sequence"`
			Ticks    int64  `json:"ticks"`
		}
		if err := json.Unmarshal(data, &meta); err != nil {
			return err
		}
		sequence, ticks = meta.Sequence, meta.Ticks
	}
	*f = PresentationFrame{Sequence: sequence, Ticks: ticks, encoded: data[:len(data):len(data)]}
	return nil
}
func (f PresentationFrame) MarshalJSON() ([]byte, error) {
	if f.encoded != nil {
		return f.encoded, nil
	}
	return json.Marshal(frameFields(f))
}

// Decoded materializes historical fields for projection or event-ID assignment.
// Its wire cache is cleared so subsequent edits cannot be hidden; fresh frames
// already own their fields.
func (f PresentationFrame) Decoded() (PresentationFrame, error) {
	if f.encoded == nil {
		return f, nil
	}
	var fields frameFields
	if err := json.Unmarshal(f.encoded, &fields); err != nil {
		return PresentationFrame{}, err
	}
	return PresentationFrame(fields), nil
}
func cacheFrame(f PresentationFrame) (PresentationFrame, error) {
	wire, err := json.Marshal(f)
	if err != nil {
		return PresentationFrame{}, err
	}
	return PresentationFrame{Sequence: f.Sequence, Ticks: f.Ticks, encoded: wire}, nil
}

func frameHeader(data []byte) (uint64, int64, bool) {
	const first = `{"sequence":`
	const second = `,"ticks":`
	if !bytes.HasPrefix(data, []byte(first)) {
		return 0, 0, false
	}
	tail := data[len(first):]
	comma := bytes.IndexByte(tail, ',')
	if comma < 0 || !bytes.HasPrefix(tail[comma:], []byte(second)) {
		return 0, 0, false
	}
	sequence, err := strconv.ParseUint(string(tail[:comma]), 10, 64)
	if err != nil {
		return 0, 0, false
	}
	tail = tail[comma+len(second):]
	end := bytes.IndexAny(tail, ",}")
	if end < 0 {
		return 0, 0, false
	}
	ticks, err := strconv.ParseInt(string(tail[:end]), 10, 64)
	return sequence, ticks, err == nil
}

// Fresh RPC frames need their fields for assigning event IDs. Historical
// storage uses lazy frames; decode new results directly to avoid that extra pass.
func DecodeComputeResult(data []byte) (*ComputeResult, error) {
	type resultFields ComputeResult
	var result ComputeResult
	wire := struct {
		*resultFields
		Frames []frameFields `json:"frames"`
	}{resultFields: (*resultFields)(&result)}
	if err := json.Unmarshal(data, &wire); err != nil {
		return nil, err
	}
	result.Frames = make([]PresentationFrame, len(wire.Frames))
	for i, f := range wire.Frames {
		result.Frames[i] = PresentationFrame(f)
	}
	return &result, nil
}
