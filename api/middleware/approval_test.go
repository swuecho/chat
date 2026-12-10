package middleware

import (
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestLLMRequestPath(t *testing.T) {
	gated := []string{
		"/api/chat_stream",
		"/api/chatbot",
		"/api/chat",
		"/api/uuid/chat_messages/0b6e4f3a-1c2d-4e5f-8a9b-0c1d2e3f4a5b/generate-suggestions",
	}
	for _, p := range gated {
		if !llmRequestPath(p) {
			t.Errorf("expected %q to require approval", p)
		}
	}
	open := []string{"/api/workspaces", "/api/uuid/chat_sessions/x", "/api/users", "/api/chat_model"}
	for _, p := range open {
		if llmRequestPath(p) {
			t.Errorf("expected %q to pass without approval", p)
		}
	}
}

func TestRequireApprovalPassesNonLLMRequests(t *testing.T) {
	called := false
	h := RequireApproval(nil)(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		called = true
	}))
	h.ServeHTTP(httptest.NewRecorder(), httptest.NewRequest(http.MethodGet, "/api/workspaces", nil))
	if !called {
		t.Fatal("non-LLM request should reach the next handler without a DB lookup")
	}
}

func TestRequireApprovalRejectsMissingUser(t *testing.T) {
	h := RequireApproval(nil)(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		t.Fatal("next handler must not run")
	}))
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, httptest.NewRequest(http.MethodPost, "/api/chat_stream", nil))
	if rec.Code != http.StatusUnauthorized {
		t.Fatalf("status = %d, want 401", rec.Code)
	}
}
