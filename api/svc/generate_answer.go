package svc

import (
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"time"

	"github.com/swuecho/chat_backend/domain"
	"github.com/swuecho/chat_backend/provider"
)

// GenerateAnswerCommand contains the application inputs for one normal answer.
type GenerateAnswerCommand struct {
	Session     ChatSession
	RequestUUID string
	UserID      int32
	BaseURL     string
	Stream      bool
}

// ModelSelector resolves the provider implementation for an application
// request. Implementations may enforce access and rate-limit policy.
type ModelSelector interface {
	SelectModel(context.Context, ChatSession, []domain.Message) (provider.ChatModel, error)
}

// AnswerChunkSink receives provider chunks without coupling the application
// workflow to HTTP or SSE.
type AnswerChunkSink interface {
	WriteAnswerChunk(context.Context, provider.StreamChunk) error
	// SuggestionsPending reports that the answer is complete and saved and its
	// follow-up questions are about to be generated.
	SuggestionsPending(ctx context.Context, answerID string) error
}

// addSuggestions generates and stores follow-up questions for an answer that is
// already saved. Failures are only logged: they must not fail the saved answer.
func addSuggestions(ctx context.Context, chat *ChatService, generator SuggestionGenerator, sink AnswerChunkSink, messageUUID string, userID int32, answer string, messages []domain.Message) json.RawMessage {
	if err := sink.SuggestionsPending(ctx, messageUUID); err != nil {
		slog.Warn("failed to report pending suggestions", "error", err, "messageUUID", messageUUID)
	}
	questions := generator.GenerateSuggestions(ctx, answer, messages)
	if len(questions) == 0 {
		return nil
	}
	suggested, err := json.Marshal(questions)
	if err != nil {
		slog.Warn("failed to marshal suggested questions", "error", err, "messageUUID", messageUUID)
		return nil
	}
	if err := chat.UpdateChatMessageSuggestions(ctx, messageUUID, userID, suggested); err != nil {
		slog.Warn("failed to save suggested questions", "error", err, "messageUUID", messageUUID)
		return nil
	}
	return suggested
}

// ChatLogPolicy decides whether a conversation should be written to the audit
// log (for example, demo/test conversations are excluded).
type ChatLogPolicy interface {
	ShouldLogChat([]domain.Message) bool
}

type discardAnswerChunks struct{}

func (discardAnswerChunks) WriteAnswerChunk(context.Context, provider.StreamChunk) error { return nil }
func (discardAnswerChunks) SuggestionsPending(context.Context, string) error             { return nil }

type allowChatLogs struct{}

func (allowChatLogs) ShouldLogChat([]domain.Message) bool { return true }

// GenerateAnswerUseCase owns the provider-to-persistence lifecycle.
type GenerateAnswerUseCase struct {
	chat      *ChatService
	lifecycle ChatRequestLifecycle
	models    ModelSelector
	chunks    AnswerChunkSink
	logPolicy ChatLogPolicy
	audit     ChatAuditLogger
}

func NewGenerateAnswerUseCase(chat *ChatService, models ModelSelector, chunks AnswerChunkSink, logPolicy ChatLogPolicy, audit ChatAuditLogger) *GenerateAnswerUseCase {
	if chunks == nil {
		chunks = discardAnswerChunks{}
	}
	if logPolicy == nil {
		logPolicy = allowChatLogs{}
	}
	return &GenerateAnswerUseCase{chat: chat, lifecycle: chat, models: models, chunks: chunks, logPolicy: logPolicy, audit: audit}
}

type GenerateAnswerResult struct {
	Answer             domain.LLMAnswer
	Messages           []domain.Message
	SuggestedQuestions json.RawMessage
}

type GenerateAnswerError struct {
	Code string
	Err  error
}

func (e *GenerateAnswerError) Error() string { return e.Code + ": " + e.Err.Error() }
func (e *GenerateAnswerError) Unwrap() error { return e.Err }

func generationError(code string, err error) error {
	return &GenerateAnswerError{Code: code, Err: err}
}

// GenerateAnswer owns the provider-to-persistence lifecycle. Successful return
// guarantees that the final answer has been durably stored.
func (u *GenerateAnswerUseCase) Execute(ctx context.Context, command GenerateAnswerCommand) (GenerateAnswerResult, error) {
	fail := func(code string, err error) (GenerateAnswerResult, error) {
		failureCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 5*time.Second)
		defer cancel()
		var transitionErr error
		if code == "canceled" {
			transitionErr = u.lifecycle.Cancel(failureCtx, command.RequestUUID, command.Session.UUID, command.UserID, code)
		} else {
			transitionErr = u.lifecycle.Fail(failureCtx, command.RequestUUID, command.Session.UUID, command.UserID, code)
		}
		if transitionErr != nil {
			// The request stays claimed, so retries of it are refused.
			slog.Error("failed to record chat request outcome", "error", transitionErr, "requestUUID", command.RequestUUID, "code", code)
		}
		return GenerateAnswerResult{}, generationError(code, err)
	}

	if u.models == nil {
		return fail("provider_selection_failed", errors.New("model selector is required"))
	}
	messages, err := u.chat.GetAskMessages(ctx, command.Session, command.RequestUUID, false)
	if err != nil {
		return fail("message_collection_failed", err)
	}
	if err := u.lifecycle.StartStreaming(ctx, command.RequestUUID, command.Session.UUID, command.UserID); err != nil {
		return fail("request_state_failed", err)
	}

	request, err := u.chat.ProviderRequest(ctx, command.Session, messages, command.RequestUUID, false, command.Stream)
	if err != nil {
		return fail("provider_request_failed", err)
	}
	model, err := u.models.SelectModel(ctx, command.Session, messages)
	if err != nil {
		return fail("provider_selection_failed", err)
	}
	answer, err := provider.ConsumeStream(ctx, model, request, func(chunk provider.StreamChunk) error {
		return u.chunks.WriteAnswerChunk(ctx, chunk)
	})
	if err != nil {
		code := "generation_failed"
		if errors.Is(err, context.Canceled) {
			code = "canceled"
		} else if errors.Is(err, context.DeadlineExceeded) {
			code = "timeout"
		}
		return fail(code, err)
	}
	if answer == nil {
		return fail("empty_answer", errors.New("provider returned no final answer"))
	}

	if u.logPolicy.ShouldLogChat(messages) && u.audit != nil {
		if err := u.audit.LogChat(ctx, command.Session, messages, answer.ReasoningContent+answer.Answer); err != nil {
			slog.Warn("failed to persist chat audit log", "error", err, "requestUUID", command.RequestUUID)
		}
	}
	message, err := u.chat.CompleteChatRequest(ctx, command.RequestUUID, command.Session.UUID, answer.AnswerId, answer.Answer, answer.ReasoningContent, command.Session.Model, command.UserID, command.BaseURL, command.Session.SummarizeMode)
	if err != nil {
		return fail("persistence_failed", err)
	}
	var suggested json.RawMessage
	if command.Session.ExploreMode {
		suggested = addSuggestions(ctx, u.chat, u.chat.suggestions, u.chunks, message.UUID, command.UserID, answer.Answer, messages)
	}
	return GenerateAnswerResult{Answer: *answer, Messages: messages, SuggestedQuestions: suggested}, nil
}
