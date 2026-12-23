package svc

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"log/slog"
	"strings"
	"time"

	"github.com/swuecho/chat_backend/domain"
	"github.com/swuecho/chat_backend/provider"
	"github.com/swuecho/chat_backend/sqlc_queries"
)

const suggestionInstruction = `Based on the conversation provided by the user, generate 3 thoughtful follow-up questions that would help explore the topic further. Return only the questions, one per line, without numbering or bullet points.`

type SuggestionGenerator interface {
	GenerateSuggestions(context.Context, string, []domain.Message) []string
}

type LLMSuggestionGenerator struct {
	q           *sqlc_queries.Queries
	openAIProxy string
}

func NewLLMSuggestionGenerator(q *sqlc_queries.Queries, openAIProxy string) *LLMSuggestionGenerator {
	return &LLMSuggestionGenerator{q: q, openAIProxy: openAIProxy}
}

// generateSuggestedQuestions generates follow-up questions based on the conversation context
func (s *LLMSuggestionGenerator) GenerateSuggestions(ctx context.Context, content string, messages []domain.Message) []string {
	questions := s.callLLMForSuggestions(ctx, suggestionMessages(content, messages))

	// Parse the response into individual questions
	lines := strings.Split(strings.TrimSpace(questions), "\n")
	var result []string
	for _, line := range lines {
		line = strings.TrimSpace(line)
		if line != "" && len(result) < 3 {
			// Clean up any numbering or bullet points that might remain
			line = strings.TrimPrefix(line, "1. ")
			line = strings.TrimPrefix(line, "2. ")
			line = strings.TrimPrefix(line, "3. ")
			line = strings.TrimPrefix(line, "- ")
			line = strings.TrimPrefix(line, "• ")
			result = append(result, line)
		}
	}

	return result
}

// suggestionMessages builds the request for follow-up questions. Providers treat
// the first message as the system prompt and reject requests without user input,
// so the instruction and the conversation must be separate messages.
func suggestionMessages(content string, messages []domain.Message) []domain.Message {
	// Only the last few messages are sent, to avoid token overflow.
	if len(messages) > 6 {
		messages = messages[len(messages)-6:]
	}

	var prompt strings.Builder
	prompt.WriteString("Conversation context:\n")
	for _, msg := range messages {
		fmt.Fprintf(&prompt, "%s: %s\n", msg.Role, msg.Content)
	}
	fmt.Fprintf(&prompt, "assistant: %s\n\nGenerate 3 follow-up questions:", content)

	return []domain.Message{
		{Role: "system", Content: suggestionInstruction},
		{Role: "user", Content: prompt.String()},
	}
}

// callLLMForSuggestions picks a model and asks it for follow-up questions.
// Failures are logged and yield no suggestions; they never fail the chat.
func (s *LLMSuggestionGenerator) callLLMForSuggestions(ctx context.Context, messages []domain.Message) string {
	model, ok := s.suggestionModel(ctx)
	if !ok {
		slog.Warn("No enabled models available for suggestions")
		return ""
	}

	ctx, cancel := context.WithTimeout(ctx, suggestionTimeout)
	defer cancel()

	answer, err := provider.Complete(ctx, providerModel(model), messages, provider.CompleteOptions{
		MaxTokens:   200, // Keep suggestions concise
		Temperature: 0.7,
		ChatUUID:    "suggestions",
		OpenAIProxy: s.openAIProxy,
	})
	if err != nil {
		slog.Warn("Failed to generate suggested questions", "model", model.Name, "error", err)
		return ""
	}
	return answer
}

const suggestionTimeout = 30 * time.Second

// suggestionModel returns the admin-selected suggestion model, falling back to
// the name-based heuristic when none is selected or it is disabled.
func (s *LLMSuggestionGenerator) suggestionModel(ctx context.Context) (sqlc_queries.ChatModel, bool) {
	selected, err := s.q.GetSuggestionChatModel(ctx)
	if err == nil {
		return selected, true
	}
	if !errors.Is(err, sql.ErrNoRows) {
		slog.Warn("Failed to load selected suggestion model", "error", err)
	}
	allModels, err := s.q.ListChatModels(ctx)
	if err != nil {
		slog.Warn("Failed to list models for suggestions", "error", err)
		return sqlc_queries.ChatModel{}, false
	}
	return selectSuggestionModel(allModels)
}

// selectSuggestionModel is the fallback when no suggestion model is selected.
// It prefers fast, cheap models, then any Gemini or GPT
// model, then any enabled model.
func selectSuggestionModel(models []sqlc_queries.ChatModel) (sqlc_queries.ChatModel, bool) {
	preferences := []func(sqlc_queries.ChatModel) bool{
		func(m sqlc_queries.ChatModel) bool {
			name := strings.ToLower(m.Name)
			return strings.Contains(name, "deepseek-chat") || strings.Contains(name, "gemini-2.0-flash")
		},
		func(m sqlc_queries.ChatModel) bool {
			apiType := strings.ToLower(m.ApiType)
			return apiType == "gemini" || (apiType == "openai" && strings.Contains(strings.ToLower(m.Name), "gpt"))
		},
		func(sqlc_queries.ChatModel) bool { return true },
	}
	for _, matches := range preferences {
		for _, model := range models {
			if model.IsEnable && matches(model) {
				return model, true
			}
		}
	}
	return sqlc_queries.ChatModel{}, false
}
