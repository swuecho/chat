package svc

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"sync"
	"testing"

	"github.com/swuecho/chat_backend/sqlc_queries"
)

func TestChatRequestLifecycleIsIdempotent(t *testing.T) {
	ctx := context.Background()
	q := sqlc_queries.New(testDB)

	user, err := q.CreateAuthUser(ctx, sqlc_queries.CreateAuthUserParams{
		Email: "request-lifecycle@test.com", Username: "request-lifecycle", Password: "test",
	})
	if err != nil {
		t.Fatalf("CreateAuthUser() error = %v", err)
	}
	defer func() {
		if err := q.DeleteAuthUser(ctx, user.Email); err != nil {
			t.Errorf("DeleteAuthUser() cleanup error = %v", err)
		}
	}()
	session, err := q.CreateChatSession(ctx, sqlc_queries.CreateChatSessionParams{
		UserID: user.ID, Uuid: "request-lifecycle-session", Topic: "Request lifecycle", Model: "test-model",
	})
	if err != nil {
		t.Fatalf("CreateChatSession() error = %v", err)
	}
	defer func() {
		if err := q.DeleteChatSession(ctx, session.ID); err != nil {
			t.Errorf("DeleteChatSession() cleanup error = %v", err)
		}
	}()

	claim := sqlc_queries.ClaimChatRequestParams{
		Uuid: "request-lifecycle-uuid", ChatSessionUuid: session.Uuid, UserID: user.ID,
	}
	if _, err := q.ClaimChatRequest(ctx, claim); err != nil {
		t.Fatalf("ClaimChatRequest() error = %v", err)
	}
	if _, err := q.ClaimChatRequest(ctx, claim); !errors.Is(err, sql.ErrNoRows) {
		t.Fatalf("concurrent claim error = %v, want sql.ErrNoRows", err)
	}

	if rows, err := q.MarkChatRequestStreaming(ctx, sqlc_queries.MarkChatRequestStreamingParams(claim)); err != nil || rows != 1 {
		t.Fatalf("MarkChatRequestStreaming() error = %v", err)
	}
	service := NewChatService(q, "", "")
	if err := service.MarkChatRequestStreaming(ctx, claim.Uuid, claim.ChatSessionUuid, claim.UserID); !errors.Is(err, ErrInvalidChatRequestTransition) {
		t.Fatalf("second streaming transition error = %v, want ErrInvalidChatRequestTransition", err)
	}
	message, err := q.CompleteChatRequestWithMessage(ctx, sqlc_queries.CompleteChatRequestWithMessageParams{
		ChatSessionUuid:    session.Uuid,
		MessageUuid:        "request-lifecycle-answer",
		Content:            "durable answer",
		Model:              "test-model",
		UserID:             user.ID,
		CreatedBy:          user.ID,
		UpdatedBy:          user.ID,
		Raw:                json.RawMessage(`{}`),
		Artifacts:          json.RawMessage(`[]`),
		SuggestedQuestions: json.RawMessage(`[]`),
		RequestUuid:        claim.Uuid,
	})
	if err != nil {
		t.Fatalf("CompleteChatRequestWithMessage() error = %v", err)
	}

	request, err := q.GetChatRequest(ctx, sqlc_queries.GetChatRequestParams(claim))
	if err != nil {
		t.Fatalf("GetChatRequest() error = %v", err)
	}
	if request.Status != "completed" || request.AssistantUuid != message.Uuid {
		t.Fatalf("unexpected completed request: %#v", request)
	}
	if _, err := q.ClaimChatRequest(ctx, claim); !errors.Is(err, sql.ErrNoRows) {
		t.Fatalf("completed retry claim error = %v, want sql.ErrNoRows", err)
	}
}

func TestChatRequestConcurrentClaimHasSingleWinner(t *testing.T) {
	ctx := context.Background()
	q := sqlc_queries.New(testDB)
	user, err := q.CreateAuthUser(ctx, sqlc_queries.CreateAuthUserParams{Email: "request-race@test.com", Username: "request-race", Password: "test"})
	if err != nil {
		t.Fatal(err)
	}
	defer q.DeleteAuthUser(ctx, user.Email)
	session, err := q.CreateChatSession(ctx, sqlc_queries.CreateChatSessionParams{UserID: user.ID, Uuid: "request-race-session", Topic: "race", Model: "test-model"})
	if err != nil {
		t.Fatal(err)
	}
	claim := sqlc_queries.ClaimChatRequestParams{Uuid: "request-race-uuid", ChatSessionUuid: session.Uuid, UserID: user.ID}
	var wg sync.WaitGroup
	errs := make(chan error, 2)
	for range 2 {
		wg.Add(1)
		go func() { defer wg.Done(); _, err := q.ClaimChatRequest(ctx, claim); errs <- err }()
	}
	wg.Wait()
	close(errs)
	winners, rejected := 0, 0
	for err := range errs {
		if err == nil {
			winners++
		} else if errors.Is(err, sql.ErrNoRows) {
			rejected++
		} else {
			t.Fatalf("unexpected claim error: %v", err)
		}
	}
	if winners != 1 || rejected != 1 {
		t.Fatalf("winners=%d rejected=%d", winners, rejected)
	}
}

func TestInvalidCompletionDoesNotInsertMessage(t *testing.T) {
	ctx := context.Background()
	q := sqlc_queries.New(testDB)
	user, err := q.CreateAuthUser(ctx, sqlc_queries.CreateAuthUserParams{Email: "invalid-transition@test.com", Username: "invalid-transition", Password: "test"})
	if err != nil {
		t.Fatal(err)
	}
	defer q.DeleteAuthUser(ctx, user.Email)
	session, err := q.CreateChatSession(ctx, sqlc_queries.CreateChatSessionParams{UserID: user.ID, Uuid: "invalid-transition-session", Topic: "invalid", Model: "test-model"})
	if err != nil {
		t.Fatal(err)
	}
	_, err = q.CompleteChatRequestWithMessage(ctx, sqlc_queries.CompleteChatRequestWithMessageParams{ChatSessionUuid: session.Uuid, MessageUuid: "orphan-answer", Content: "must not persist", Model: "test-model", UserID: user.ID, CreatedBy: user.ID, UpdatedBy: user.ID, Raw: json.RawMessage(`{}`), Artifacts: json.RawMessage(`[]`), SuggestedQuestions: json.RawMessage(`[]`), RequestUuid: "missing-request"})
	if !errors.Is(err, sql.ErrNoRows) {
		t.Fatalf("completion error=%v, want sql.ErrNoRows", err)
	}
	_, err = q.GetChatMessageByUUID(ctx, sqlc_queries.GetChatMessageByUUIDParams{Uuid: "orphan-answer", UserID: user.ID})
	if !errors.Is(err, sql.ErrNoRows) {
		t.Fatalf("orphan message lookup error=%v, want sql.ErrNoRows", err)
	}
}

func TestCanceledChatRequestCanBeClaimedAgain(t *testing.T) {
	ctx := context.Background()
	q := sqlc_queries.New(testDB)

	user, err := q.CreateAuthUser(ctx, sqlc_queries.CreateAuthUserParams{
		Email: "request-cancel@test.com", Username: "request-cancel", Password: "test",
	})
	if err != nil {
		t.Fatalf("CreateAuthUser() error = %v", err)
	}
	defer func() { _ = q.DeleteAuthUser(ctx, user.Email) }()
	session, err := q.CreateChatSession(ctx, sqlc_queries.CreateChatSessionParams{
		UserID: user.ID, Uuid: "request-cancel-session", Topic: "Request cancel", Model: "test-model",
	})
	if err != nil {
		t.Fatalf("CreateChatSession() error = %v", err)
	}
	defer func() { _ = q.DeleteChatSession(ctx, session.ID) }()

	service := NewChatService(q, "", "")
	requestUUID := "request-cancel-uuid"
	if err := service.Claim(ctx, requestUUID, session.Uuid, user.ID); err != nil {
		t.Fatalf("Claim() error = %v", err)
	}
	if err := service.StartStreaming(ctx, requestUUID, session.Uuid, user.ID); err != nil {
		t.Fatalf("StartStreaming() error = %v", err)
	}
	// A stopped answer must leave the request in a state the status CHECK
	// constraint accepts, or it stays "streaming" and can never be retried.
	if err := service.Cancel(ctx, requestUUID, session.Uuid, user.ID, "canceled"); err != nil {
		t.Fatalf("Cancel() error = %v", err)
	}
	state, err := service.State(ctx, requestUUID, session.Uuid, user.ID)
	if err != nil {
		t.Fatalf("State() error = %v", err)
	}
	if state.Status != ChatRequestCanceled {
		t.Fatalf("status after cancel = %q, want %q", state.Status, ChatRequestCanceled)
	}
	if err := service.Claim(ctx, requestUUID, session.Uuid, user.ID); err != nil {
		t.Fatalf("re-claim after cancel error = %v", err)
	}
}
