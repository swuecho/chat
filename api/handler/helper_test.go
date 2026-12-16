package handler

import (
	"context"
	"database/sql"
	"testing"

	"github.com/swuecho/chat_backend/requestctx"
	"github.com/swuecho/chat_backend/testutil"
)

var testDB *sql.DB

func TestMain(m *testing.M) {
	testutil.RunWithTestDB(m, func(db *sql.DB) { testDB = db })
}

// getContextWithUser creates a background context with the given user ID.
func getContextWithUser(userID int) context.Context {
	return requestctx.WithPrincipal(context.Background(), requestctx.Principal{UserID: int32(userID), Role: "user"})
}
