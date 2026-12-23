package svc

import (
	"context"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/swuecho/chat_backend/domain"
	"github.com/swuecho/chat_backend/provider"
	"github.com/swuecho/chat_backend/sqlc_queries"
)

func TestSelectSuggestionModel(t *testing.T) {
	claude := sqlc_queries.ChatModel{ID: 1, Name: "claude-sonnet", ApiType: "claude", IsEnable: true}
	gpt := sqlc_queries.ChatModel{ID: 2, Name: "gpt-4o", ApiType: "openai", IsEnable: true}
	flash := sqlc_queries.ChatModel{ID: 3, Name: "gemini-2.0-flash", ApiType: "gemini", IsEnable: true}
	disabledFlash := sqlc_queries.ChatModel{ID: 4, Name: "deepseek-chat", ApiType: "openai", IsEnable: false}

	cases := []struct {
		name   string
		models []sqlc_queries.ChatModel
		wantID int32
		wantOK bool
	}{
		{"preferred model wins", []sqlc_queries.ChatModel{claude, gpt, flash}, 3, true},
		{"disabled preferred model is skipped", []sqlc_queries.ChatModel{claude, disabledFlash, gpt}, 2, true},
		{"falls back to any enabled model", []sqlc_queries.ChatModel{disabledFlash, claude}, 1, true},
		{"no enabled models", []sqlc_queries.ChatModel{disabledFlash}, 0, false},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			got, ok := selectSuggestionModel(tc.models)
			if ok != tc.wantOK || got.ID != tc.wantID {
				t.Fatalf("selectSuggestionModel() = (%d, %v), want (%d, %v)", got.ID, ok, tc.wantID, tc.wantOK)
			}
		})
	}
}

// Providers reject requests that contain only one message, so the suggestion
// request must reach the model through each provider's own validation.
func TestSuggestionMessagesAreAcceptedByProviders(t *testing.T) {
	t.Setenv("TEST_SUGGESTION_API_KEY", "test")
	cases := []struct {
		apiType  string
		response string
	}{
		{"openai", `{"id":"1","choices":[{"message":{"role":"assistant","content":"Q1\nQ2\nQ3"}}]}`},
		{"claude", `{"id":"1","type":"message","role":"assistant","content":[{"type":"text","text":"Q1\nQ2\nQ3"}]}`},
	}
	for _, tc := range cases {
		t.Run(tc.apiType, func(t *testing.T) {
			var body string
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				raw, _ := io.ReadAll(r.Body)
				body = string(raw)
				w.Header().Set("Content-Type", "application/json")
				_, _ = io.WriteString(w, tc.response)
			}))
			defer server.Close()

			messages := suggestionMessages("the answer", []domain.Message{{Role: "user", Content: "the question"}})
			answer, err := provider.Complete(context.Background(),
				provider.ModelConfig{Name: "test-model", APIType: tc.apiType, APIAuthHeader: "x-api-key", APIAuthKey: "TEST_SUGGESTION_API_KEY", URL: server.URL + "/v1/chat/completions"},
				messages, provider.CompleteOptions{MaxTokens: 200})
			if err != nil {
				t.Fatalf("Complete() error = %v", err)
			}
			if answer != "Q1\nQ2\nQ3" {
				t.Fatalf("Complete() = %q", answer)
			}
			for _, want := range []string{"the question", "the answer", "follow-up questions"} {
				if !strings.Contains(body, want) {
					t.Errorf("request body is missing %q: %s", want, body)
				}
			}
		})
	}
}
