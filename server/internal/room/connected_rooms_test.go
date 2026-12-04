package room

import (
	"context"
	"testing"
)

func TestConnectedRoomCollectionStartsEmptyAndFencesCleanup(t *testing.T) {
	s := New(nil, nil, nil)
	s.EnableConnectedRoomScheduling()
	if due, err := s.Due(context.Background(), 128); err != nil || len(due) != 0 {
		t.Fatal("empty collection accessed storage", err)
	}
	s.RegisterConnectedRoom("room-a")
	ids, enabled := s.connectedRoomIDs()
	if !enabled || len(ids) != 1 || ids[0] != "room-a" {
		t.Fatal(ids)
	}
	epoch := s.connectedRooms["room-a"]
	s.RegisterConnectedRoom("room-a")
	s.forgetConnectedRoom("room-a", epoch)
	if ids, _ = s.connectedRoomIDs(); len(ids) != 1 {
		t.Fatal("late cleanup removed a newly authenticated registration")
	}
	s.forgetConnectedRoom("room-a", s.connectedRooms["room-a"])
	if ids, _ = s.connectedRoomIDs(); len(ids) != 0 {
		t.Fatal(ids)
	}
	restarted := New(nil, nil, nil)
	restarted.EnableConnectedRoomScheduling()
	if ids, _ = restarted.connectedRoomIDs(); len(ids) != 0 {
		t.Fatal("new process inherited old registrations")
	}
}

