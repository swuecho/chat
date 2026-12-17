package svc

import (
	"context"
	"sync"
	"testing"

	"github.com/swuecho/chat_backend/domain"
)

func historyPrompts(t *testing.T, messages []SessionHistoryMessage) []SessionHistoryMessage {
	t.Helper()
	var prompts []SessionHistoryMessage
	for _, m := range messages {
		if m.IsPrompt {
			prompts = append(prompts, m)
		}
	}
	return prompts
}

func TestHistoryGivesLegacySessionOneDefaultPrompt(t *testing.T) {
	q, userID := createWorkspaceUser(t, "history-legacy")
	workspace := createWorkspaceRecord(t, q, userID, "history-legacy-workspace", false)
	createActiveSessionTestChatSession(t, q, userID, workspace.ID, "history-legacy-session")
	service := NewSessionConversationService(q)
	query := SessionHistoryQuery{SessionUUID: "history-legacy-session", UserID: userID, Page: PageWindow{Limit: 100}}

	for i := range 2 {
		messages, err := service.History(context.Background(), query)
		if err != nil {
			t.Fatal(err)
		}
		prompts := historyPrompts(t, messages)
		if len(prompts) != 1 || prompts[0].Text != defaultSystemPromptText {
			t.Fatalf("read %d: prompts = %+v, want the default prompt once", i+1, prompts)
		}
		if !messages[0].IsPrompt {
			t.Fatalf("read %d: the prompt must come first: %+v", i+1, messages)
		}
	}
}

func TestHistoryKeepsExistingPrompt(t *testing.T) {
	q, userID := createWorkspaceUser(t, "history-existing")
	workspace := createWorkspaceRecord(t, q, userID, "history-existing-workspace", false)
	createActiveSessionTestChatSession(t, q, userID, workspace.ID, "history-existing-session")
	service := NewSessionConversationService(q)
	ctx := context.Background()
	if err := service.EnsureSystemPrompt(ctx, "history-existing-session", userID, "Be brief"); err != nil {
		t.Fatal(err)
	}

	messages, err := service.History(ctx, SessionHistoryQuery{SessionUUID: "history-existing-session", UserID: userID, Page: PageWindow{Limit: 100}})
	if err != nil {
		t.Fatal(err)
	}
	if prompts := historyPrompts(t, messages); len(prompts) != 1 || prompts[0].Text != "Be brief" {
		t.Fatalf("prompts = %+v, want the session's own prompt", prompts)
	}
}

func TestHistoryHidesOtherUsersSessions(t *testing.T) {
	q, ownerID := createWorkspaceUser(t, "history-owner")
	_, otherID := createWorkspaceUser(t, "history-other")
	workspace := createWorkspaceRecord(t, q, ownerID, "history-owner-workspace", false)
	createActiveSessionTestChatSession(t, q, ownerID, workspace.ID, "history-owner-session")
	service := NewSessionConversationService(q)
	ctx := context.Background()

	_, err := service.History(ctx, SessionHistoryQuery{SessionUUID: "history-owner-session", UserID: otherID, Page: PageWindow{Limit: 100}})
	if !domain.IsKind(err, domain.KindNotFound) {
		t.Fatalf("cross-owner history error = %v, want not found", err)
	}
	if exists, err := service.HasSystemPrompt(ctx, "history-owner-session"); err != nil || exists {
		t.Fatalf("cross-owner read created a prompt: exists=%v err=%v", exists, err)
	}
	if _, err := service.History(ctx, SessionHistoryQuery{SessionUUID: "history-missing-session", UserID: ownerID, Page: PageWindow{Limit: 100}}); !domain.IsKind(err, domain.KindNotFound) {
		t.Fatalf("unknown session error = %v, want not found", err)
	}
}

func TestHistoryConcurrentReadsCreateOnePrompt(t *testing.T) {
	q, userID := createWorkspaceUser(t, "history-race")
	workspace := createWorkspaceRecord(t, q, userID, "history-race-workspace", false)
	createActiveSessionTestChatSession(t, q, userID, workspace.ID, "history-race-session")
	service := NewSessionConversationService(q)
	query := SessionHistoryQuery{SessionUUID: "history-race-session", UserID: userID, Page: PageWindow{Limit: 100}}

	var wg sync.WaitGroup
	errs := make(chan error, 8)
	for range 8 {
		wg.Add(1)
		go func() {
			defer wg.Done()
			_, err := service.History(context.Background(), query)
			errs <- err
		}()
	}
	wg.Wait()
	close(errs)
	for err := range errs {
		if err != nil {
			t.Fatalf("concurrent history read failed: %v", err)
		}
	}
	prompts, err := q.GetChatPromptsBySessionUUID(context.Background(), "history-race-session")
	if err != nil {
		t.Fatal(err)
	}
	if len(prompts) != 1 {
		t.Fatalf("active prompts = %d, want 1", len(prompts))
	}
}
