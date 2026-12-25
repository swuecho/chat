package handler

import (
	"bytes"
	"context"
	"fmt"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/google/uuid"
	"github.com/gorilla/mux"
	"github.com/swuecho/chat_backend/apicontract"
	"github.com/swuecho/chat_backend/sqlc_queries"
	"github.com/swuecho/chat_backend/svc"
	"gotest.tools/v3/assert"
)

func TestChatFileAccessIsLimitedToOwner(t *testing.T) {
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
		UserID: ownerID, Topic: "private", MaxLength: 10, Uuid: uuid.NewString(), Model: "gpt-4o",
	})
	assert.NilError(t, err)

	const contents = "top-secret-contents"
	file, err := q.CreateChatFile(ctx, sqlc_queries.CreateChatFileParams{
		Name: "secret.txt", Data: []byte(contents), UserID: ownerID,
		ChatSessionUuid: session.Uuid, MimeType: "text/plain",
	})
	assert.NilError(t, err)

	router := mux.NewRouter()
	NewChatFileHandler(svc.NewChatFileService(q)).Register(router, apicontract.NewRegistry(apicontract.Info{Title: "test", Version: "test"}))
	do := func(method string, userID int32) *httptest.ResponseRecorder {
		req := httptest.NewRequest(method, fmt.Sprintf("/download/%d", file.ID), nil).
			WithContext(getContextWithUser(int(userID)))
		rec := httptest.NewRecorder()
		router.ServeHTTP(rec, req)
		return rec
	}

	// Another user's file looks the same as a missing one.
	rec := do(http.MethodGet, otherID)
	assert.Equal(t, rec.Code, http.StatusNotFound)
	assert.Equal(t, rec.Header().Get("Content-Disposition"), "")
	assert.Equal(t, do(http.MethodDelete, otherID).Code, http.StatusNotFound)

	// The owner can still download it, so the rejected delete removed nothing.
	rec = do(http.MethodGet, ownerID)
	assert.Equal(t, rec.Code, http.StatusOK)
	assert.Equal(t, rec.Body.String(), contents)

	assert.Equal(t, do(http.MethodDelete, ownerID).Code, http.StatusOK)
	assert.Equal(t, do(http.MethodGet, ownerID).Code, http.StatusNotFound)
}

func TestChatFileUploadIsLimitedToSessionOwner(t *testing.T) {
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
		UserID: ownerID, Topic: "private", MaxLength: 10, Uuid: uuid.NewString(), Model: "gpt-4o",
	})
	assert.NilError(t, err)

	router := mux.NewRouter()
	NewChatFileHandler(svc.NewChatFileService(q)).Register(router, apicontract.NewRegistry(apicontract.Info{Title: "test", Version: "test"}))
	upload := func(userID int32, sessionUUID string) int {
		t.Helper()
		var body bytes.Buffer
		form := multipart.NewWriter(&body)
		assert.NilError(t, form.WriteField("session-uuid", sessionUUID))
		part, err := form.CreateFormFile("file", "note.txt")
		assert.NilError(t, err)
		_, err = part.Write([]byte("note"))
		assert.NilError(t, err)
		assert.NilError(t, form.Close())

		req := httptest.NewRequest(http.MethodPost, "/upload", &body).WithContext(getContextWithUser(int(userID)))
		req.Header.Set("Content-Type", form.FormDataContentType())
		rec := httptest.NewRecorder()
		router.ServeHTTP(rec, req)
		return rec.Code
	}
	fileCount := func() int {
		t.Helper()
		files, err := q.ListChatFilesWithContentBySessionUUID(ctx, session.Uuid)
		assert.NilError(t, err)
		return len(files)
	}

	// Another user's session looks the same as a missing one.
	assert.Equal(t, upload(otherID, session.Uuid), http.StatusNotFound)
	assert.Equal(t, upload(ownerID, uuid.NewString()), http.StatusNotFound)
	assert.Equal(t, fileCount(), 0)

	assert.Equal(t, upload(ownerID, session.Uuid), http.StatusCreated)
	assert.Equal(t, fileCount(), 1)
}
