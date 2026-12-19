package provider

import (
	"context"
	"errors"
	"strings"
	"testing"
	"time"

	"github.com/swuecho/chat_backend/domain"
)

func runTestModel(t *testing.T, prompt string) ([]string, *domain.LLMAnswer, error) {
	t.Helper()
	zero := time.Duration(0)
	model := &TestChatModel{delay: &zero}
	request := Request{
		ChatUUID: "chat-uuid",
		Messages: []domain.Message{
			{Role: "system", Content: "system prompt"},
			{Role: "user", Content: "test_demo_bestqa"},
			{Role: "assistant", Content: TestAnswer},
			{Role: "user", Content: prompt},
		},
	}
	var deltas []string
	answer, err := ConsumeStream(context.Background(), model, request, func(chunk StreamChunk) error {
		deltas = append(deltas, chunk.Content)
		return nil
	})
	return deltas, answer, err
}

func TestTestChatModelStreamsWordsThatJoinToTheAnswer(t *testing.T) {
	deltas, answer, err := runTestModel(t, "hello")
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if len(deltas) < 5 {
		t.Fatalf("expected the answer in many chunks, got %d", len(deltas))
	}
	if got := strings.Join(deltas, ""); got != TestAnswer {
		t.Fatalf("deltas join to %q, want %q", got, TestAnswer)
	}
	if answer.Answer != TestAnswer {
		t.Fatalf("final answer %q, want %q", answer.Answer, TestAnswer)
	}
}

func TestTestChatModelSlowMarkerStreamsTheSlowAnswer(t *testing.T) {
	deltas, answer, err := runTestModel(t, "please "+TestSlowMarker)
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if got := strings.Join(deltas, ""); got != TestSlowAnswer || answer.Answer != TestSlowAnswer {
		t.Fatalf("got deltas %q and answer %q, want %q", got, answer.Answer, TestSlowAnswer)
	}
}

func TestTestChatModelFailMarkerFailsAfterSomeChunks(t *testing.T) {
	deltas, answer, err := runTestModel(t, TestFailMarker)
	if !errors.Is(err, ErrTestModelFailure) {
		t.Fatalf("expected ErrTestModelFailure, got %v", err)
	}
	if answer != nil {
		t.Fatalf("expected no final answer, got %+v", answer)
	}
	if len(deltas) != testFailAfterChunks {
		t.Fatalf("expected %d chunks before the failure, got %d", testFailAfterChunks, len(deltas))
	}
}

func TestTestChatModelOnlyReadsTheLatestUserMessage(t *testing.T) {
	zero := time.Duration(0)
	model := &TestChatModel{delay: &zero}
	request := Request{Messages: []domain.Message{
		{Role: "user", Content: "test_demo_bestqa " + TestFailMarker},
		{Role: "assistant", Content: "failed"},
		{Role: "user", Content: "try again"},
	}}
	answer, err := ConsumeStream(context.Background(), model, request, nil)
	if err != nil || answer.Answer != TestAnswer {
		t.Fatalf("expected the default answer, got %+v, %v", answer, err)
	}
}

func TestTestChatModelStopsWhenCanceled(t *testing.T) {
	model := NewTestChatModel(nil)
	ctx, cancel := context.WithCancel(context.Background())
	request := Request{Messages: []domain.Message{{Role: "user", Content: TestSlowMarker}}}
	received := 0
	_, err := ConsumeStream(ctx, model, request, func(StreamChunk) error {
		received++
		if received == 2 {
			cancel()
		}
		return nil
	})
	if !errors.Is(err, context.Canceled) {
		t.Fatalf("expected context.Canceled, got %v", err)
	}
	if received != 2 {
		t.Fatalf("expected the stream to stop after 2 chunks, got %d", received)
	}
}
