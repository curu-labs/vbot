// Package postgres wires github.com/jackc/pgx/v5/stdlib into session/sqlstore
// so packages that only need session domain types or session.MemoryStore never
// pull in the PostgreSQL driver.
package postgres

import (
	"database/sql"

	"github.com/curu-labs/agent-core/cluster"
	"github.com/curu-labs/vbot-controld/internal/storage/sqlstore"
	_ "github.com/jackc/pgx/v5/stdlib"
)

// OpenDB opens and configures a PostgreSQL *sql.DB owned by vbot-controld.
func OpenDB(pgDSN string) (*sql.DB, error) {
	db, err := sql.Open("pgx", pgDSN)
	if err != nil {
		return nil, err
	}
	db.SetMaxOpenConns(32)
	db.SetMaxIdleConns(8)
	return db, nil
}

// Open opens a PostgreSQL-backed session store at pgDSN with an optional hot event bus.
func Open(pgDSN string, hotBus cluster.EventBus) (*sqlstore.Store, error) {
	return OpenWithOptions(pgDSN, hotBus, sqlstore.Options{})
}

// OpenWithOptions opens a PostgreSQL-backed session store with table prefixing or custom options.
func OpenWithOptions(pgDSN string, hotBus cluster.EventBus, opts sqlstore.Options) (*sqlstore.Store, error) {
	db, err := OpenDB(pgDSN)
	if err != nil {
		return nil, err
	}
	st, err := sqlstore.NewWithOptions(db, sqlstore.DialectPostgres, hotBus, opts)
	if err != nil {
		_ = db.Close()
		return nil, err
	}
	return st, nil
}
