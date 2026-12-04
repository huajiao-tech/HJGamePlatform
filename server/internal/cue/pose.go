// Package cue contains presentation-only validation shared by both gateways.
package cue

import "math"

const TTLMillis int64 = 1500
const MaxSequence uint64 = 9007199254740991

type Input struct {
	MatchID  string  `json:"matchId"`
	Revision uint64  `json:"revision"`
	TurnID   uint64  `json:"turnId"`
	Seq      uint64  `json:"seq"`
	DX       float64 `json:"dx"`
	DY       float64 `json:"dy"`
	Pullback float64 `json:"pullback"`
	Visible  bool    `json:"visible"`
}
type Pose struct {
	Input
	UserID   string `json:"userId"`
	ClientID string `json:"clientId"`
	StreamID string `json:"streamId"`
}

func (c Input) Valid() bool {
	if len(c.MatchID) == 0 || len(c.MatchID) > 128 {
		return false
	}
	for _, r := range c.MatchID {
		if !(r >= 'a' && r <= 'z' || r >= 'A' && r <= 'Z' || r >= '0' && r <= '9' || r == '-' || r == '_' || r == '.') {
			return false
		}
	}
	return c.Revision > 0 && c.Revision <= MaxSequence && c.TurnID <= MaxSequence && c.Seq > 0 && c.Seq <= MaxSequence &&
		!math.IsNaN(c.DX) && !math.IsInf(c.DX, 0) && !math.IsNaN(c.DY) && !math.IsInf(c.DY, 0) &&
		!math.IsNaN(c.Pullback) && !math.IsInf(c.Pullback, 0) && c.Pullback >= 0 && c.Pullback <= 2 && math.Abs(c.DX*c.DX+c.DY*c.DY-1) <= .001
}
