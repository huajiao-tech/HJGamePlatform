package cue

import (
	"math"
	"testing"
)

func TestInputValidation(t *testing.T) {
	base := Input{MatchID: "match-1", Revision: 1, Seq: 1, DX: 1, Visible: true}
	for _, name := range []string{"valid", "sequence", "revision", "match", "direction", "nan", "pullback", "turn"} {
		t.Run(name, func(t *testing.T) {
			q := base
			switch name {
			case "sequence":
				q.Seq = 0
			case "revision":
				q.Revision = MaxSequence + 1
			case "match":
				q.MatchID = "bad/match"
			case "direction":
				q.DY = 1
			case "nan":
				q.DX = math.NaN()
			case "pullback":
				q.Pullback = 3
			case "turn":
				q.TurnID = MaxSequence + 1
			}
			if q.Valid() != (name == "valid") {
				t.Fatal(name)
			}
		})
	}
}
