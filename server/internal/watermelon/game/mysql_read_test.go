//go:build watermelon_load

package game_test

import (
	dbroom "billiards.local/server/internal/room"
	"context"
	"database/sql"
	"errors"
	"os"
	"strconv"
	"strings"
	"testing"
	"time"

	"billiards.local/server/internal/watermelon/game"
	_ "github.com/go-sql-driver/mysql"
)

// Exercise actual wire-level prepares, values and cancellation with one owned
// MySQL connection. Per-call prepare/execute/close adds avoidable round trips.
func TestMySQLReadStatementReuse(t *testing.T) {
	file := os.Getenv("WATERMELON_TEST_DSN_FILE")
	if file == "" {
		t.Skip("owned MySQL DSN required")
	}
	raw, err := os.ReadFile(file)
	if err != nil {
		t.Fatal(err)
	}
	db, err := sql.Open("mysql", strings.TrimSpace(string(raw)))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	db.SetMaxOpenConns(1)
	db.SetMaxIdleConns(1)
	ctx := context.Background()
	if err = game.Bootstrap(ctx, db); err != nil {
		t.Fatal(err)
	}
	store := &game.SQLStore{DB: db}
	room := &game.Room{ID: "prepared-room", Code: "READ01", Revision: 1, Players: []*game.Player{}}
	if err = store.Commit(ctx, 0, room, nil); err != nil {
		t.Fatal(err)
	}
	read := func() {
		t.Helper()
		r, e := store.Load(ctx, room.ID)
		if e != nil || r.ID != room.ID {
			t.Fatal("load lost bound identifier", e)
		}
		rev, e := store.Revision(ctx, room.ID)
		if e != nil || rev != 1 {
			t.Fatal("revision", rev, e)
		}
		if _, e = store.Operation(ctx, "user'with\\quote", "operation'"); !errors.Is(e, game.ErrNotFound) {
			t.Fatal("operation parameter handling", e)
		}
	}
	count := func() int {
		t.Helper()
		var name, value string
		if e := db.QueryRow("SHOW GLOBAL STATUS LIKE 'Com_stmt_prepare'").Scan(&name, &value); e != nil {
			t.Fatal(e)
		}
		n, e := strconv.Atoi(value)
		if e != nil {
			t.Fatal(e)
		}
		return n
	}
	read()
	before := count()
	for range 12 {
		read()
	}
	after := count()
	if after != before {
		t.Fatalf("hot reads repeated %d prepares after warmup", after-before)
	}
	cancelled, cancel := context.WithCancel(ctx)
	cancel()
	if _, err = store.Load(cancelled, room.ID); !errors.Is(err, context.Canceled) {
		t.Fatal("cancelled read", err)
	}
	read()
	cold := &game.SQLStore{DB: db}
	if _, err = cold.Load(cancelled, room.ID); !errors.Is(err, context.Canceled) {
		t.Fatal("cancelled first prepare", err)
	}
	if r, e := cold.Load(ctx, room.ID); e != nil || r.ID != room.ID {
		t.Fatal("failed prepare poisoned subsequent reads", e)
	}
}

// Repeated concurrent bursts should reuse the bounded eight-connection pool,
// rather than closing half of it and dialing fresh connections on every burst.
func TestMySQLAuthorityConnectionReuse(t *testing.T) {
	file := os.Getenv("WATERMELON_TEST_DSN_FILE")
	if file == "" {
		t.Skip("owned MySQL DSN required")
	}
	raw, err := os.ReadFile(file)
	if err != nil {
		t.Fatal(err)
	}
	ctx := context.Background()
	db, err := dbroom.Open(ctx, strings.TrimSpace(string(raw)))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	original := map[int64]bool{}
	for burst := range 3 {
		conns := make([]*sql.Conn, 0, 8)
		for range 8 {
			conn, e := db.Conn(ctx)
			if e != nil {
				t.Fatal(e)
			}
			conns = append(conns, conn)
			var id int64
			if e = conn.QueryRowContext(ctx, "SELECT CONNECTION_ID()").Scan(&id); e != nil {
				t.Fatal(e)
			}
			if burst == 0 {
				original[id] = true
			} else if !original[id] {
				t.Error("burst redialed a connection within the existing pool bound")
			}
		}
		for _, conn := range conns {
			if err = conn.Close(); err != nil {
				t.Fatal(err)
			}
		}
	}
	if closed := db.Stats().MaxIdleClosed; closed != 0 {
		t.Fatalf("pool discarded %d reusable connections between bursts", closed)
	}
}

// Writes reuse bound statements on the transaction's own connection. One
// available connection also catches accidental prepares after BeginTx.
func TestMySQLTransactionStatementReuse(t *testing.T) {
	file := os.Getenv("WATERMELON_TEST_DSN_FILE")
	if file == "" {
		t.Skip("owned MySQL DSN required")
	}
	raw, err := os.ReadFile(file)
	if err != nil {
		t.Fatal(err)
	}
	db, err := sql.Open("mysql", strings.TrimSpace(string(raw)))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	db.SetMaxOpenConns(1)
	db.SetMaxIdleConns(1)
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	if err := game.Bootstrap(ctx, db); err != nil {
		t.Fatal(err)
	}
	store := &game.SQLStore{DB: db}
	r := &game.Room{ID: "transaction-room", Code: "TXN001", Revision: 1, Players: []*game.Player{{ID: "user'with\\quote"}}}
	if err := store.Commit(ctx, 0, r, nil); err != nil {
		t.Fatal(err)
	}
	write := func() {
		t.Helper()
		before := r.Revision
		r.Revision++
		o := &game.Operation{User: r.Players[0].ID, ID: "op'" + strconv.FormatUint(r.Revision, 10), Hash: []byte("bound"), Receipt: game.Receipt{Revision: r.Revision}}
		if err := store.Commit(ctx, before, r, o); err != nil {
			t.Fatal(err)
		}
		got, err := store.Operation(ctx, o.User, o.ID)
		if err != nil || got.Receipt.Revision != r.Revision {
			t.Fatal("transaction lost bound receipt", got, err)
		}
	}
	count := func() int {
		t.Helper()
		var name, value string
		if err := db.QueryRowContext(ctx, "SHOW GLOBAL STATUS LIKE 'Com_stmt_prepare'").Scan(&name, &value); err != nil {
			t.Fatal(err)
		}
		n, err := strconv.Atoi(value)
		if err != nil {
			t.Fatal(err)
		}
		return n
	}
	write()
	before := count()
	for range 12 {
		write()
	}
	if after := count(); after != before {
		t.Fatalf("hot transactions repeated %d prepares after warmup", after-before)
	}
	if err := store.Commit(ctx, r.Revision-1, r, nil); !errors.Is(err, game.ErrConflict) {
		t.Fatal("CAS changed", err)
	}
	cancelled, stop := context.WithCancel(ctx)
	stop()
	if err := store.Commit(cancelled, r.Revision, r, nil); !errors.Is(err, context.Canceled) {
		t.Fatal("cancelled transaction", err)
	}
	if got, err := store.Load(ctx, r.ID); err != nil || got.Revision != r.Revision {
		t.Fatal("failed commit changed durable state", got, err)
	}
}
