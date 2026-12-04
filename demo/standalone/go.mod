module example.com/game-platform-demo/standalone

go 1.26.2

require (
	example.com/game-platform-demo v0.0.0
	github.com/go-sql-driver/mysql v1.10.0
)

require filippo.io/edwards25519 v1.2.0 // indirect

replace example.com/game-platform-demo => ..
