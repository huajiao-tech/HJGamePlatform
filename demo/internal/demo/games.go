package demo

const (
	GameID           = "20000001"
	GomokuGameID     = "20000002"
	WatermelonGameID = "20000003"
)

type demoGame struct {
	ID     string `json:"mg_id"`
	Name   string `json:"name"`
	Module string `json:"module"`
}

var demoGames = []demoGame{
	{GameID, "桌球", "billiards"},
	{GomokuGameID, "五子棋", "gomoku"},
	{WatermelonGameID, "合成大西瓜", "watermelon"},
}

func supportsGame(id string, standalone bool) bool {
	for _, game := range demoGames {
		if game.ID == id {
			return standalone || id == GameID
		}
	}
	return false
}
