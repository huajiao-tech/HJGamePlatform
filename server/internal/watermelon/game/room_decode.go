package game

import "encoding/json"

// Only the owned-document decoder borrows frame slices. The public frame JSON
// decoder still copies caller-owned input. No decoded fields or frame bytes are
// mutable aliases of a driver buffer; sql.Row.Scan into []byte owns its copy.
type storedFrame PresentationFrame

func (f *storedFrame) UnmarshalJSON(data []byte) error {
	return (*PresentationFrame)(f).readJSON(data)
}

type playerFields Player
type roomFields Room

type storedPlayer struct {
	playerFields
	Frames     []storedFrame `json:"frames"`
	FrameStart uint64        `json:"frameStart"`
	FrameCount int           `json:"frameCount"`
}

type storedRoom struct {
	roomFields
	Players             []*storedPlayer `json:"players"`
	FrameStorageVersion int             `json:"frameStorageVersion"`
}

func decodeOwnedRoom(data []byte) (*Room, error) {
	if len(data) == 0 {
		return nil, ErrNotFound
	}
	var stored storedRoom
	if err := json.Unmarshal(data, &stored); err != nil {
		return nil, err
	}
	room := Room(stored.roomFields)
	if stored.FrameStorageVersion != 0 {
		if stored.FrameStorageVersion != 1 {
			return nil, fail("frame_storage_version")
		}
		room.frameStorage = &frameStorageState{MatchID: room.MatchID, Windows: make(map[string]frameRange)}
	}
	if stored.Players != nil {
		room.Players = make([]*Player, len(stored.Players))
	}
	for i, p := range stored.Players {
		if p == nil {
			continue
		}
		player := Player(p.playerFields)
		if p.Frames != nil {
			player.Frames = make([]PresentationFrame, len(p.Frames))
		}
		for j, f := range p.Frames {
			player.Frames[j] = PresentationFrame(f)
		}
		room.Players[i] = &player
		if room.frameStorage != nil {
			room.frameStorage.Windows[player.ID] = frameRange{First: p.FrameStart, Last: player.FrameSequence, Count: p.FrameCount}
		}
	}
	return &room, nil
}
