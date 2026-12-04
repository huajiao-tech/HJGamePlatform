package game_test

import (
	"billiards.local/server/internal/watermelon/game"
	"testing"
)

func decodedFrame(t testing.TB, f game.PresentationFrame) game.PresentationFrame {
	t.Helper()
	value, err := f.Decoded()
	if err != nil {
		t.Fatal(err)
	}
	return value
}
