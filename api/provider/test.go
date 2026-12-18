package provider

import (
	"context"
	"errors"
	"strings"
	"time"

	"github.com/swuecho/chat_backend/domain"
)

// Markers in the latest user message that change how TestChatModel answers.
// E2E tests use them to exercise streaming without a real provider.
const (
	// TestSlowMarker makes the answer stream slowly enough to stop it midway.
	TestSlowMarker = "test_slow"
	// TestFailMarker makes the stream fail after a few chunks.
	TestFailMarker = "test_fail"
)

// TestAnswer is the default answer of TestChatModel.
const TestAnswer = "Hi, I am a chatbot. I can help you to find the best answer for your question. Please ask me a question."

// TestSlowAnswer is streamed one word at a time with testSlowChunkDelay between words.
var TestSlowAnswer = strings.TrimSpace(strings.Repeat("This answer streams slowly so it can be stopped. ", 8))

// ErrTestModelFailure is the error TestFailMarker produces.
var ErrTestModelFailure = errors.New("test model failure")

const (
	testChunkDelay     = 10 * time.Millisecond
	testSlowChunkDelay = 150 * time.Millisecond
	// testFailAfterChunks is how many chunks stream before a TestFailMarker failure.
	testFailAfterChunks = 3
)

// TestChatModel implements ChatModel for testing.
type TestChatModel struct {
	h Handler
	// delay overrides the per-chunk delay; tests set it to zero.
	delay *time.Duration
}

// NewTestChatModel creates a new TestChatModel.
func NewTestChatModel(h Handler) *TestChatModel {
	return &TestChatModel{h: h}
}

func (m *TestChatModel) Stream(ctx context.Context, input Request) (<-chan StreamChunk, error) {
	answerID := generateAnswerID(input.ChatUUID, input.Regenerate, input.NewID)

	prompt := latestUserMessage(input.Messages)
	answer, delay := TestAnswer, testChunkDelay
	failAfter := -1
	switch {
	case strings.Contains(prompt, TestFailMarker):
		failAfter = testFailAfterChunks
	case strings.Contains(prompt, TestSlowMarker):
		answer, delay = TestSlowAnswer, testSlowChunkDelay
	}
	if m.delay != nil {
		delay = *m.delay
	}

	chunks := splitWords(answer)
	ch := make(chan StreamChunk)
	go func() {
		defer close(ch)
		for i, chunk := range chunks {
			if i == failAfter {
				emitChunk(ctx, ch, StreamChunk{ID: answerID, Err: ErrTestModelFailure})
				return
			}
			if i > 0 && !sleepCtx(ctx, delay) {
				return
			}
			if !emitChunk(ctx, ch, StreamChunk{ID: answerID, Content: chunk}) {
				return
			}
		}
		emitChunk(ctx, ch, StreamChunk{
			ID:          answerID,
			Done:        true,
			FinalAnswer: &domain.LLMAnswer{Answer: answer, AnswerId: answerID},
		})
	}()
	return ch, nil
}

func latestUserMessage(msgs []domain.Message) string {
	for i := len(msgs) - 1; i >= 0; i-- {
		if msgs[i].Role == "user" {
			return msgs[i].Content
		}
	}
	return ""
}

// splitWords splits s into chunks that concatenate back to s, each ending
// after a space so deltas look like a real token stream.
func splitWords(s string) []string {
	var chunks []string
	for len(s) > 0 {
		i := strings.IndexByte(s, ' ')
		if i < 0 {
			chunks = append(chunks, s)
			break
		}
		chunks = append(chunks, s[:i+1])
		s = s[i+1:]
	}
	return chunks
}

func sleepCtx(ctx context.Context, d time.Duration) bool {
	if d <= 0 {
		return ctx.Err() == nil
	}
	t := time.NewTimer(d)
	defer t.Stop()
	select {
	case <-ctx.Done():
		return false
	case <-t.C:
		return true
	}
}
