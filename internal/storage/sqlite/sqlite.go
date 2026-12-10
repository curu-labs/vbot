// Package sqlite wires modernc.org/sqlite into session/sqlstore so packages
// that only need session domain types or session.MemoryStore never pull in the
// SQLite driver.
package sqlite

import (
	"database/sql"

	"github.com/curu-labs/agent-core/cluster"
	"github.com/curu-labs/vbot-controld/internal/storage/sqlstore"
	_ "modernc.org/sqlite"
)

// OpenDB opens and configures a SQLite *sql.DB owned by vbot-controld.
func OpenDB(dsn string) (*sql.DB, error) {
	db, err := sql.Open("sqlite", dsn)
	if err != nil {
		return nil, err
	}
	db.SetMaxOpenConns(1)
	return db, nil
}

// Open opens a SQLite-backed session store at dsn with an optional hot event bus.
func Open(dsn string, hotBus cluster.EventBus) (*sqlstore.Store, error) {
	return OpenWithOptions(dsn, hotBus, sqlstore.Options{})
}

// OpenWithOptions opens a SQLite-backed session store with table prefixing or custom options.
func OpenWithOptions(dsn string, hotBus cluster.EventBus, opts sqlstore.Options) (*sqlstore.Store, error) {
	db, err := OpenDB(dsn)
	if err != nil {
		return nil, err
	}
	st, err := sqlstore.NewWithOptions(db, sqlstore.DialectSQLite, hotBus, opts)
	if err != nil {
		_ = db.Close()
		return nil, err
	}
	return st, nil
}
