package room

func validInstanceID(id string) bool {
	if len(id) == 0 || len(id) > 64 || id[0] < '1' || id[0] > '9' {
		return false
	}
	for _, c := range id {
		if c < '0' || c > '9' {
			return false
		}
	}
	return true
}

