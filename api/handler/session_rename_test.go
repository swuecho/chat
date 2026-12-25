package handler

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/google/uuid"
	"github.com/gorilla/mux"
	"github.com/swuecho/chat_backend/apicontract"
	"github.com/swuecho/chat_backend/sqlc_queries"
	"github.com/swuecho/chat_backend/svc"
	"gotest.tools/v3/assert"
)

func TestSessionRenameIsLimitedToOwner(t *testing.T) {
	q := sqlc_queries.New(testDB)
	ctx := context.Background()

	createUser := func(name string) int32 {
		t.Helper()
		id := name + "-" + uuid.NewString()
		user, err := q.CreateAuthUser(ctx, sqlc_queries.CreateAuthUserParams{
			Email: id + "@example.com", Username: id, Password: "hashed-password",
		})
		assert.NilError(t, err)
		return user.ID
	}
	ownerID, otherID := createUser("owner"), createUser("other")

	session, err := q.CreateChatSession(ctx, sqlc_queries.CreateChatSessionParams{
		UserID: ownerID, Topic: "original", MaxLength: 10, Uuid: uuid.NewString(), Model: "gpt-4o",
	})
	assert.NilError(t, err)

	h := NewChatSessionHandler(svc.NewChatSessionService(q))
	router := mux.NewRouter()
	h.Register(router, apicontract.NewRegistry(apicontract.Info{Title: "test", Version: "test"}))
	rename := func(userID int32, sessionUUID string) int {
		req := httptest.NewRequest(http.MethodPut, "/uuid/chat_sessions/topic/"+sessionUUID, strings.NewReader(`{"topic":"renamed"}`)).
			WithContext(getContextWithUser(int(userID)))
		req.Header.Set("Content-Type", "application/json")
		rec := httptest.NewRecorder()
		router.ServeHTTP(rec, req)
		return rec.Code
	}
	topic := func() string {
		t.Helper()
		stored, err := q.GetChatSessionByUUID(ctx, session.Uuid)
		assert.NilError(t, err)
		return stored.Topic
	}

	// Another user's session looks the same as a missing one.
	assert.Equal(t, rename(otherID, session.Uuid), http.StatusNotFound)
	assert.Equal(t, topic(), "original")
	assert.Equal(t, rename(ownerID, uuid.NewString()), http.StatusNotFound)

	assert.Equal(t, rename(ownerID, session.Uuid), http.StatusOK)
	assert.Equal(t, topic(), "renamed")
}
