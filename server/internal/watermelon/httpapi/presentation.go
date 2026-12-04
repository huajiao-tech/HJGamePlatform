package httpapi

import "billiards.local/server/internal/watermelon/game"

type presentationCursor = game.PresentationCursor

func presentationAt(self *game.SelfView, now int64) *game.SelfView {
	return game.PresentationAt(self, now)
}
func presentationView(self *game.SelfView, cursor presentationCursor, reset bool) (*game.SelfView, presentationCursor, error) {
	return game.PresentationView(self, cursor, reset)
}
