package room

import "billiards.local/server/internal/player"

func expireAuthority(r *Room) error {
	if err := r.resetMatch(); err != nil {
		return err
	}
	r.Seats = [2]string{}
	r.Profiles = [2]*player.Profile{}
	r.SeatSessions = [2]string{}
	r.SeatExpiresMS = [2]int64{}
	r.Closed = true
	r.Revision++
	return nil
}

