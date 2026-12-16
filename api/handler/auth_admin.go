package handler

import (
	"github.com/swuecho/chat_backend/dto"
)

// --- Request/response types ---

type UserStat struct {
	Email                            string `json:"email"`
	FirstName                        string `json:"firstName"`
	LastName                         string `json:"lastName"`
	TotalChatMessages                int64  `json:"totalChatMessages"`
	TotalChatMessagesTokenCount      int64  `json:"totalChatMessagesTokenCount"`
	TotalChatMessages3Days           int64  `json:"totalChatMessages3Days"`
	TotalChatMessages3DaysTokenCount int64  `json:"totalChatMessages3DaysTokenCount"`
	AvgChatMessages3DaysTokenCount   int64  `json:"avgChatMessages3DaysTokenCount"`
	RateLimit                        int32  `json:"rateLimit"`
	IsApproved                       bool   `json:"isApproved"`
}

// UserApprovalRequest approves or revokes a user's access to LLM requests.
type UserApprovalRequest struct {
	Email    string `json:"email"`
	Approved bool   `json:"approved"`
}

type userApprovalHTTPResponse struct {
	Email    string `json:"email"`
	Approved bool   `json:"approved"`
}

type RateLimitRequest struct {
	Email     string `json:"email"`
	RateLimit int32  `json:"rateLimit"`
}

func (r *RateLimitRequest) Validate() error {
	if r.Email == "" {
		return dto.ErrValidationInvalidInput("email is required")
	}
	if r.RateLimit <= 0 {
		return dto.ErrValidationInvalidInput("rateLimit must be positive")
	}
	return nil
}
