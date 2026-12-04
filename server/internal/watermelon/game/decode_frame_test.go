package game

import (
	"testing"
)

func decodedFrame(t testing.TB, f PresentationFrame) PresentationFrame {
	t.Helper()
	value, err := f.Decoded()
	if err != nil {
		t.Fatal(err)
	}
	return value
}
