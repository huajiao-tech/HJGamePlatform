package game

import (
	"encoding/json"
	"log/slog"
)

// Send-time metadata is not part of the committed checkpoint or cursor. Keep
// unchanging checkpoints eligible for wire de-duplication and sample age only
// when actually sending a self_state, using its envelope's serverTimeMs.
func PresentationAt(self *SelfView, now int64) *SelfView {
	if self == nil {
		return nil
	}
	view := *self
	view.StateAgeMs = 0
	if view.Status != "playing" || view.Checkpoint == nil || view.Checkpoint.Phase != "playing" || now <= view.SimulationStartedAt || view.Checkpoint.Ticks < 0 {
		return &view
	}
	// Unsigned subtraction represents even the full signed timestamp range
	// without overflowing. Divide before multiplying to avoid ticks*1000 overflow.
	elapsed := uint64(now) - uint64(view.SimulationStartedAt)
	ticks := uint64(view.Checkpoint.Ticks)
	seconds := ticks / 60
	if seconds > elapsed/1000 {
		return &view
	}
	age := elapsed - seconds*1000
	// floor(elapsed - ticks*1000/60) = elapsed - ceil(ticks*1000/60).
	// Preserve a sub-tick remainder without overstating the age by one millisecond.
	remainder := (ticks%60*1000 + 59) / 60
	if age <= remainder {
		return &view
	}
	age -= remainder
	const maxJSONInteger uint64 = 9_007_199_254_740_991
	if age > maxJSONInteger {
		slog.Error("presentation_clock_range", "matchId", view.MatchID, "stateAgeMs", age, "maximum", maxJSONInteger)
		age = maxJSONInteger
	}
	view.StateAgeMs = int64(age)
	return &view
}

// A cursor belongs to one connection. It is advanced only after a successful
// write, and can never expose frames belonging to a different private view.
type PresentationCursor struct {
	MatchID     string
	Sequence    uint64
	Initialized bool
}

func PresentationView(self *SelfView, cursor PresentationCursor, reset bool) (*SelfView, PresentationCursor, error) {
	if self == nil {
		return nil, PresentationCursor{}, nil
	}
	view := *self
	reset = reset || !cursor.Initialized || cursor.MatchID != self.MatchID || cursor.Sequence > self.FrameSequence
	if len(self.Frames) > 0 && self.Frames[0].Sequence > cursor.Sequence+1 {
		reset = true
	}
	view.PresentationReset = reset
	view.Frames = []PresentationFrame{}
	if reset {
		// Restore the latest committed pose without replaying past effects.
		view.Events = json.RawMessage("[]")
		if len(self.Frames) > 0 {
			latest, err := self.Frames[len(self.Frames)-1].Decoded()
			if err != nil {
				return nil, cursor, err
			}
			latest.Events = []PresentationEvent{}
			view.Frames = append(view.Frames, latest)
		}
	} else {
		for _, frame := range self.Frames {
			if frame.Sequence > cursor.Sequence {
				var err error
				frame, err = frame.Decoded()
				if err != nil {
					return nil, cursor, err
				}
				view.Frames = append(view.Frames, frame)
			}
		}
	}
	return &view, PresentationCursor{MatchID: self.MatchID, Sequence: self.FrameSequence, Initialized: true}, nil
}
