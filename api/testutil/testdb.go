// Package testutil provides shared test helpers for integration tests.
package testutil

import (
	"database/sql"
	"fmt"
	"io"
	"log"
	"os"
	"testing"
	"time"

	_ "github.com/lib/pq"
	"github.com/ory/dockertest/v3"
	"github.com/ory/dockertest/v3/docker"
)

// containerExpirySeconds is a safety net that lets Docker remove the container
// if the test binary dies before cleanup runs (a panic or a kill). It must be
// longer than a full test run, or the database would vanish mid-run.
const containerExpirySeconds = 15 * 60

// RunWithTestDB starts a PostgreSQL container, passes the migrated database to
// setup, runs the tests and removes the container before exiting. Use it from
// TestMain instead of calling os.Exit yourself, since os.Exit skips defers:
//
//	func TestMain(m *testing.M) {
//	    testutil.RunWithTestDB(m, func(db *sql.DB) { testDB = db })
//	}
func RunWithTestDB(m *testing.M, setup func(*sql.DB)) {
	db, cleanup := NewTestDB(m)
	setup(db)
	code := m.Run()
	cleanup()
	os.Exit(code)
}

// NewTestDB spins up a PostgreSQL Docker container, runs schema migrations,
// and returns the database handle and a cleanup function. The caller must
// call cleanup before the process exits; prefer RunWithTestDB.
func NewTestDB(m *testing.M) (*sql.DB, func()) {
	pool, err := dockertest.NewPool("")
	if err != nil {
		log.Fatalf("Could not construct pool: %s", err)
	}

	if err := pool.Client.Ping(); err != nil {
		log.Fatalf("Could not connect to Docker: %s", err)
	}

	resource, err := pool.RunWithOptions(&dockertest.RunOptions{
		Repository: "postgres",
		Tag:        "12",
		Env: []string{
			"POSTGRES_PASSWORD=secret",
			"POSTGRES_USER=user_name",
			"POSTGRES_DB=dbname",
			"listen_addresses = '*'",
		},
	}, func(config *docker.HostConfig) {
		config.AutoRemove = true
		config.RestartPolicy = docker.RestartPolicy{Name: "no"}
	})
	if err != nil {
		log.Fatalf("Could not start resource: %s", err)
	}

	// After the container starts, remove it before exiting on any setup failure.
	fatalf := func(format string, args ...any) {
		if err := pool.Purge(resource); err != nil {
			log.Printf("Could not purge resource: %s", err)
		}
		log.Fatalf(format, args...)
	}

	hostAndPort := resource.GetHostPort("5432/tcp")
	databaseURL := fmt.Sprintf("postgres://user_name:secret@%s/dbname?sslmode=disable", hostAndPort)

	log.Println("Connecting to database on url: ", databaseURL)

	if err := resource.Expire(containerExpirySeconds); err != nil {
		fatalf("Could not set container expiry: %s", err)
	}

	var db *sql.DB
	pool.MaxWait = 120 * time.Second
	if err = pool.Retry(func() error {
		db, err = sql.Open("postgres", databaseURL)
		if err != nil {
			return err
		}
		return db.Ping()
	}); err != nil {
		fatalf("Could not connect to docker: %s", err)
	}

	// Run schema migrations
	schemaPath := "./sqlc/schema.sql"
	// Also try parent path for sub-package tests
	if _, err := os.Stat(schemaPath); os.IsNotExist(err) {
		schemaPath = "../sqlc/schema.sql"
	}

	file, err := os.Open(schemaPath)
	if err != nil {
		fatalf("Could not open schema file: %s", err)
	}
	defer file.Close()

	schemaBytes, err := io.ReadAll(file)
	if err != nil {
		fatalf("Could not read schema file: %s", err)
	}

	if _, err := db.Exec(string(schemaBytes)); err != nil {
		fatalf("Could not execute SQL: %s", err)
	}

	cleanup := func() {
		_ = db.Close()
		if err := pool.Purge(resource); err != nil {
			log.Printf("Could not purge resource: %s", err)
		}
	}

	return db, cleanup
}
