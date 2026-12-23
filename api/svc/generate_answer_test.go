package svc

import (
	"context"
	"encoding/json"
	"slices"
	"testing"

	"github.com/swuecho/chat_backend/domain"
	"github.com/swuecho/chat_backend/provider"
	"github.com/swuecho/chat_backend/sqlc_queries"
)

type generateAnswerModel struct {
	chunks []provider.StreamChunk
}

type generateAnswerModelSelector struct{ model provider.ChatModel }

func (s generateAnswerModelSelector) SelectModel(context.Context, ChatSession, []domain.Message) (provider.ChatModel, error) {
	return s.model, nil
}

type generateAnswerChunkSink struct {
	delivered *string
	steps     *[]string
}

func (s generateAnswerChunkSink) SuggestionsPending(_ context.Context, answerID string) error {
	*s.steps = append(*s.steps, "pending "+answerID+" after "+*s.delivered)
	return nil
}

// recordingSuggestions records the stored answer at the time questions are
// generated, then runs after (for example, to disconnect the client).
type recordingSuggestions struct {
	t     *testing.T
	steps *[]string
	after func()
}

func (s recordingSuggestions) GenerateSuggestions(context.Context, string, []domain.Message) []string {
	var saved string
	if err := testDB.QueryRow(`SELECT content FROM chat_message WHERE uuid = 'generate-answer-response'`).Scan(&saved); err != nil {
		s.t.Errorf("answer was not saved before generating suggestions: %v", err)
	}
	*s.steps = append(*s.steps, "generate with saved "+saved)
	if s.after != nil {
		s.after()
	}
	return []string{"next?"}
}

func (s generateAnswerChunkSink) WriteAnswerChunk(_ context.Context, chunk provider.StreamChunk) error {
	*s.delivered += chunk.Content
	return nil
}

type noChatLogs struct{}

func (noChatLogs) ShouldLogChat([]domain.Message) bool { return false }

func (m generateAnswerModel) Stream(ctx context.Context, _ provider.Request) (<-chan provider.StreamChunk, error) {
	ch := make(chan provider.StreamChunk, len(m.chunks))
	go func() {
		defer close(ch)
		for _, chunk := range m.chunks {
			select {
			case <-ctx.Done():
				return
			case ch <- chunk:
			}
		}
	}()
	return ch, nil
}

func TestGenerateAnswerPersistsBeforeReturningSuccess(t *testing.T) {
	ctx := context.Background()
	q := sqlc_queries.New(testDB)
	user, err := q.CreateAuthUser(ctx, sqlc_queries.CreateAuthUserParams{
		Email: "generate-answer@test.com", Username: "generate-answer", Password: "test",
	})
	if err != nil {
		t.Fatal(err)
	}
	defer q.DeleteAuthUser(ctx, user.Email)

	model, err := q.CreateChatModel(ctx, sqlc_queries.CreateChatModelParams{
		Name: "generate-answer-model", Label: "Generate answer", Url: "http://provider.invalid/v1/chat/completions",
		UserID: user.ID, ApiType: "openai",
	})
	if err != nil {
		t.Fatal(err)
	}
	defer q.DeleteChatModel(ctx, sqlc_queries.DeleteChatModelParams{ID: model.ID, UserID: user.ID})

	sessionRecord, err := q.CreateChatSession(ctx, sqlc_queries.CreateChatSessionParams{
		UserID: user.ID, Uuid: "generate-answer-session", Topic: "Generate answer", Model: model.Name,
	})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := testDB.ExecContext(ctx, `UPDATE chat_session SET explore_mode = true WHERE id = $1`, sessionRecord.ID); err != nil {
		t.Fatal(err)
	}
	sessionRecord.ExploreMode = true
	if _, err := q.CreateChatPrompt(ctx, sqlc_queries.CreateChatPromptParams{
		Uuid: "generate-answer-prompt", ChatSessionUuid: sessionRecord.Uuid, Role: "system", Content: "Be useful",
		UserID: user.ID, CreatedBy: user.ID, UpdatedBy: user.ID,
	}); err != nil {
		t.Fatal(err)
	}
	if _, err := q.CreateChatMessage(ctx, sqlc_queries.CreateChatMessageParams{
		Uuid: "generate-answer-question", ChatSessionUuid: sessionRecord.Uuid, Role: "user", Content: "Hello",
		Model: model.Name, UserID: user.ID, CreatedBy: user.ID, UpdatedBy: user.ID,
		Raw: json.RawMessage(`{}`), Artifacts: json.RawMessage(`[]`), SuggestedQuestions: json.RawMessage(`[]`),
	}); err != nil {
		t.Fatal(err)
	}
	if _, err := q.ClaimChatRequest(ctx, sqlc_queries.ClaimChatRequestParams{
		Uuid: "generate-answer-request", ChatSessionUuid: sessionRecord.Uuid, UserID: user.ID,
	}); err != nil {
		t.Fatal(err)
	}

	service := NewChatService(q, "", "")
	var delivered string
	var steps []string
	// The client goes away while the questions are being generated.
	requestCtx, disconnect := context.WithCancel(ctx)
	defer disconnect()
	service.suggestions = recordingSuggestions{t: t, steps: &steps, after: disconnect}
	useCase := NewGenerateAnswerUseCase(service, generateAnswerModelSelector{model: generateAnswerModel{chunks: []provider.StreamChunk{
		{ID: "generate-answer-response", Content: "durable "},
		{ID: "generate-answer-response", Content: "answer"},
		{Done: true, FinalAnswer: &domain.LLMAnswer{AnswerId: "generate-answer-response", Answer: "durable answer"}},
	}}}, generateAnswerChunkSink{delivered: &delivered, steps: &steps}, noChatLogs{}, nil)
	result, err := useCase.Execute(requestCtx, GenerateAnswerCommand{
		Session: chatSessionFromRecord(sessionRecord), RequestUUID: "generate-answer-request", UserID: user.ID,
	})
	if err != nil {
		t.Fatal(err)
	}
	if result.Answer.Answer != "durable answer" || delivered != "durable answer" {
		t.Fatalf("result=%#v delivered=%q", result.Answer, delivered)
	}
	request, err := q.GetChatRequest(ctx, sqlc_queries.GetChatRequestParams{
		Uuid: "generate-answer-request", ChatSessionUuid: sessionRecord.Uuid, UserID: user.ID,
	})
	if err != nil {
		t.Fatal(err)
	}
	if request.Status != "completed" || request.AssistantUuid != "generate-answer-response" {
		t.Fatalf("workflow returned before durable completion: %#v", request)
	}
	if want := []string{"pending generate-answer-response after durable answer", "generate with saved durable answer"}; !slices.Equal(steps, want) {
		t.Fatalf("suggestion steps = %q, want %q", steps, want)
	}

	delivered, steps = "", nil
	regenerate := NewRegenerateAnswerUseCase(service, NewChatSessionService(q), generateAnswerModelSelector{model: generateAnswerModel{chunks: []provider.StreamChunk{
		{ID: "generate-answer-response", Content: "again"},
		{Done: true, FinalAnswer: &domain.LLMAnswer{AnswerId: "generate-answer-response", Answer: "again"}},
	}}}, generateAnswerChunkSink{delivered: &delivered, steps: &steps}, noChatLogs{}, recordingSuggestions{t: t, steps: &steps}, nil)
	if _, err := regenerate.Execute(ctx, RegenerateAnswerCommand{
		SessionUUID: sessionRecord.Uuid, MessageUUID: "generate-answer-response", UserID: user.ID,
	}); err != nil {
		t.Fatal(err)
	}
	if want := []string{"pending generate-answer-response after again", "generate with saved again"}; !slices.Equal(steps, want) {
		t.Fatalf("regenerate suggestion steps = %q, want %q", steps, want)
	}
	message, err := q.GetChatMessageByUUID(ctx, sqlc_queries.GetChatMessageByUUIDParams{Uuid: "generate-answer-response", UserID: user.ID})
	if err != nil {
		t.Fatal(err)
	}
	if string(message.SuggestedQuestions) != `["next?"]` {
		t.Fatalf("saved suggestions = %s", message.SuggestedQuestions)
	}
}
