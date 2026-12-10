package middleware

import (
	"net/http"
	"strings"

	"github.com/swuecho/chat_backend/dto"
	"github.com/swuecho/chat_backend/requestctx"
	"github.com/swuecho/chat_backend/sqlc_queries"
)

// llmRequestPath reports whether the path triggers a model call and must be
// gated by admin approval.
func llmRequestPath(path string) bool {
	return strings.HasSuffix(path, "/chat") ||
		strings.HasSuffix(path, "/chat_stream") ||
		strings.HasSuffix(path, "/chatbot") ||
		strings.HasSuffix(path, "/generate-suggestions")
}

// RequireApproval rejects LLM requests from users an admin has not approved.
// Superusers are always approved. Other endpoints pass through so pending
// users can still sign in and see the app.
func RequireApproval(q *sqlc_queries.Queries) func(http.Handler) http.Handler {
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if !llmRequestPath(r.URL.Path) {
				next.ServeHTTP(w, r)
				return
			}

			userID, err := requestctx.UserID(r.Context())
			if err != nil {
				apiErr := dto.ErrAuthInvalidCredentials
				apiErr.Detail = "User identification required"
				apiErr.DebugInfo = err.Error()
				dto.RespondWithAPIError(w, apiErr)
				return
			}

			approved, err := q.IsUserApproved(r.Context(), userID)
			if err != nil {
				apiErr := dto.ErrInternalUnexpected
				apiErr.Detail = "Could not check account approval"
				apiErr.DebugInfo = err.Error()
				dto.RespondWithAPIError(w, apiErr)
				return
			}
			if !approved {
				dto.RespondWithAPIError(w, dto.ErrAuthApprovalPending)
				return
			}

			next.ServeHTTP(w, r)
		})
	}
}
