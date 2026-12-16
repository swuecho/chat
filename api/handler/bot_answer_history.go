package handler

import (
	"net/http"
	"time"

	"github.com/gorilla/mux"
	"github.com/swuecho/chat_backend/apicontract"
	"github.com/swuecho/chat_backend/dto"
	"github.com/swuecho/chat_backend/httpx"
	"github.com/swuecho/chat_backend/svc"
	"github.com/swuecho/chat_backend/validation"
)

type BotAnswerHistoryHandler struct {
	service *svc.BotAnswerHistoryService
}

func NewBotAnswerHistoryHandler(service *svc.BotAnswerHistoryService) *BotAnswerHistoryHandler {
	return &BotAnswerHistoryHandler{service: service}
}

type botAnswerHistoryResponse struct {
	ID           int32     `json:"id"`
	BotUUID      string    `json:"botUuid"`
	UserID       int32     `json:"userId"`
	Prompt       string    `json:"prompt"`
	Answer       string    `json:"answer"`
	Model        string    `json:"model"`
	TokensUsed   int32     `json:"tokensUsed"`
	CreatedAt    time.Time `json:"createdAt"`
	UpdatedAt    time.Time `json:"updatedAt"`
	UserUsername string    `json:"userUsername"`
	UserEmail    string    `json:"userEmail"`
}

// botAnswerHistoryRecordResponse is a stored history row without user details.
type botAnswerHistoryRecordResponse struct {
	ID         int32     `json:"id"`
	BotUUID    string    `json:"botUuid"`
	UserID     int32     `json:"userId"`
	Prompt     string    `json:"prompt"`
	Answer     string    `json:"answer"`
	Model      string    `json:"model"`
	TokensUsed int32     `json:"tokensUsed"`
	CreatedAt  time.Time `json:"createdAt"`
	UpdatedAt  time.Time `json:"updatedAt"`
}

type botAnswerHistoryPageResponse struct {
	Items  []botAnswerHistoryResponse `json:"items"`
	Total  int64                      `json:"total"`
	Limit  int32                      `json:"limit"`
	Offset int32                      `json:"offset"`
}

func (h *BotAnswerHistoryHandler) Register(router *mux.Router, registry *apicontract.Registry) {
	op := func(method, path, operationID, summary string, status int, parameters ...apicontract.Parameter) apicontract.Operation {
		return apicontract.Operation{Method: method, Path: path, OperationID: operationID, Summary: summary,
			Tags: []string{"Bot history"}, SuccessStatus: status, Security: apicontract.BearerAuth(), Parameters: parameters}
	}
	maxPageSize := validation.MaxPageSize
	maxLatest := 500
	id := apicontract.PositiveIntegerPathParameter("id")
	botUUID := apicontract.UUIDPathParameter("bot_uuid")
	userID := apicontract.StringPathParameter("user_id")
	userID.Description = "Ignored; the authenticated user's history is used."
	limit, offset := apicontract.IntegerQueryParameter("limit", 1, &maxPageSize), apicontract.IntegerQueryParameter("offset", 0, nil)

	apicontract.RegisterJSON(router, registry, op(http.MethodPost, "/bot_answer_history", "createBotAnswerHistory", "Record a bot answer", http.StatusCreated), h.CreateBotAnswerHistory)
	apicontract.RegisterJSON(router, registry, op(http.MethodGet, "/bot_answer_history/{id}", "getBotAnswerHistory", "Get a bot answer history entry", http.StatusOK, id), h.GetBotAnswerHistoryByID)
	apicontract.RegisterJSON(router, registry, op(http.MethodGet, "/bot_answer_history/bot/{bot_uuid}", "listBotAnswerHistory", "List answer history for a bot", http.StatusOK, botUUID, limit, offset), h.getBotAnswerHistoryByBotUUID)
	apicontract.RegisterJSON(router, registry, op(http.MethodGet, "/bot_answer_history/user/{user_id}", "listUserBotAnswerHistory", "List the authenticated user's bot answer history", http.StatusOK, userID, limit, offset), h.GetBotAnswerHistoryByUserID)
	apicontract.RegisterJSON(router, registry, op(http.MethodPut, "/bot_answer_history/{id}", "updateBotAnswerHistory", "Update a bot answer history entry", http.StatusOK, id), h.UpdateBotAnswerHistory)
	apicontract.RegisterJSON(router, registry, op(http.MethodDelete, "/bot_answer_history/{id}", "deleteBotAnswerHistory", "Delete a bot answer history entry", http.StatusNoContent, id), h.DeleteBotAnswerHistory)
	apicontract.RegisterJSON(router, registry, op(http.MethodGet, "/bot_answer_history/bot/{bot_uuid}/count", "countBotAnswerHistory", "Count answer history entries for a bot", http.StatusOK, botUUID), h.getBotAnswerHistoryCountByBotUUID)
	apicontract.RegisterJSON(router, registry, op(http.MethodGet, "/bot_answer_history/user/{user_id}/count", "countUserBotAnswerHistory", "Count the authenticated user's bot answer history", http.StatusOK, userID), h.GetBotAnswerHistoryCountByUserID)
	apicontract.RegisterJSON(router, registry, op(http.MethodGet, "/bot_answer_history/bot/{bot_uuid}/latest", "listLatestBotAnswerHistory", "List the latest answers for a bot", http.StatusOK,
		botUUID, apicontract.IntegerQueryParameter("limit", 1, &maxLatest)), h.GetLatestBotAnswerHistoryByBotUUID)
}

func botAnswerHistoryRecord(history svc.BotAnswerHistory) botAnswerHistoryRecordResponse {
	return botAnswerHistoryRecordResponse{ID: history.ID, BotUUID: history.BotUuid, UserID: history.UserID, Prompt: history.Prompt,
		Answer: history.Answer, Model: history.Model, TokensUsed: history.TokensUsed, CreatedAt: history.CreatedAt, UpdatedAt: history.UpdatedAt}
}

func botAnswerHistoryDetail(item svc.BotAnswerHistoryDetail) botAnswerHistoryResponse {
	return botAnswerHistoryResponse{ID: item.ID, BotUUID: item.BotUuid, UserID: item.UserID, Prompt: item.Prompt, Answer: item.Answer,
		Model: item.Model, TokensUsed: item.TokensUsed, CreatedAt: item.CreatedAt, UpdatedAt: item.UpdatedAt,
		UserUsername: item.UserUsername, UserEmail: item.UserEmail}
}

// botAnswerHistoryDetails maps rows that share the detail row's columns. A nil
// input stays nil so empty results keep encoding as JSON null.
func botAnswerHistoryDetails[T any](rows []T, detail func(T) svc.BotAnswerHistoryDetail) []botAnswerHistoryResponse {
	if rows == nil {
		return nil
	}
	items := make([]botAnswerHistoryResponse, len(rows))
	for i, row := range rows {
		items[i] = botAnswerHistoryDetail(detail(row))
	}
	return items
}

func (h *BotAnswerHistoryHandler) CreateBotAnswerHistory(r *http.Request, request createBotAnswerHistoryRequest) (botAnswerHistoryRecordResponse, error) {
	userID, err := authenticatedUserID(r)
	if err != nil {
		return botAnswerHistoryRecordResponse{}, err
	}
	history, err := h.service.CreateBotAnswerHistory(r.Context(), svc.CreateBotAnswerHistoryInput{
		BotUUID: request.BotUUID, UserID: userID, Prompt: request.Prompt,
		Answer: request.Answer, Model: request.Model, TokensUsed: request.TokensUsed,
	})
	if err != nil {
		return botAnswerHistoryRecordResponse{}, dto.WrapError(err, "Failed to create bot answer history")
	}
	return botAnswerHistoryRecord(history), nil
}

func (h *BotAnswerHistoryHandler) GetBotAnswerHistoryByID(r *http.Request, _ apicontract.NoBody) (botAnswerHistoryResponse, error) {
	id, err := positiveInt32Param(r, "id")
	if err != nil {
		return botAnswerHistoryResponse{}, err
	}
	history, err := h.service.GetBotAnswerHistoryByID(r.Context(), id)
	if err != nil {
		return botAnswerHistoryResponse{}, dto.WrapError(err, "Failed to get bot answer history")
	}
	return botAnswerHistoryDetail(history), nil
}

func (h *BotAnswerHistoryHandler) getBotAnswerHistoryByBotUUID(r *http.Request, _ apicontract.NoBody) (botAnswerHistoryPageResponse, error) {
	botUUID := mux.Vars(r)["bot_uuid"]
	page, err := httpx.ParsePage(r)
	if err != nil {
		return botAnswerHistoryPageResponse{}, err
	}
	history, err := h.service.GetBotAnswerHistoryByBotUUID(r.Context(), svc.BotAnswerHistoryPageQuery{BotUUID: botUUID, Page: svc.PageWindow{Limit: page.Limit, Offset: page.Offset}})
	if err != nil {
		return botAnswerHistoryPageResponse{}, dto.WrapError(err, "Failed to get bot answer history")
	}

	totalCount, err := h.service.GetBotAnswerHistoryCountByBotUUID(r.Context(), botUUID)
	if err != nil {
		return botAnswerHistoryPageResponse{}, dto.WrapError(err, "Failed to get bot answer history count")
	}
	items := make([]botAnswerHistoryResponse, len(history))
	for i, item := range history {
		items[i] = botAnswerHistoryResponse{ID: item.ID, BotUUID: item.BotUuid, UserID: item.UserID, Prompt: item.Prompt, Answer: item.Answer, Model: item.Model, TokensUsed: item.TokensUsed, CreatedAt: item.CreatedAt, UpdatedAt: item.UpdatedAt, UserUsername: item.UserUsername, UserEmail: item.UserEmail}
	}
	return botAnswerHistoryPageResponse{Items: items, Total: totalCount, Limit: page.Limit, Offset: page.Offset}, nil
}

func (h *BotAnswerHistoryHandler) GetBotAnswerHistoryByUserID(r *http.Request, _ apicontract.NoBody) (botAnswerHistoryPageResponse, error) {
	ctx := r.Context()
	userID, err := authenticatedUserID(r)
	if err != nil {
		return botAnswerHistoryPageResponse{}, err
	}
	page, err := httpx.ParsePage(r)
	if err != nil {
		return botAnswerHistoryPageResponse{}, err
	}
	history, err := h.service.GetBotAnswerHistoryByUserID(ctx, svc.UserAnswerHistoryPageQuery{UserID: userID, Page: svc.PageWindow{Limit: page.Limit, Offset: page.Offset}})
	if err != nil {
		return botAnswerHistoryPageResponse{}, dto.WrapError(err, "Failed to get bot answer history")
	}
	total, err := h.service.GetBotAnswerHistoryCountByUserID(ctx, userID)
	if err != nil {
		return botAnswerHistoryPageResponse{}, dto.WrapError(err, "Failed to get bot answer history count")
	}
	items := botAnswerHistoryDetails(history, func(row svc.BotAnswerHistoryByUser) svc.BotAnswerHistoryDetail {
		return svc.BotAnswerHistoryDetail(row)
	})
	return botAnswerHistoryPageResponse{Items: items, Total: total, Limit: page.Limit, Offset: page.Offset}, nil
}

func (h *BotAnswerHistoryHandler) UpdateBotAnswerHistory(r *http.Request, params updateBotAnswerHistoryRequest) (botAnswerHistoryRecordResponse, error) {
	id, err := positiveInt32Param(r, "id")
	if err != nil {
		return botAnswerHistoryRecordResponse{}, err
	}
	history, err := h.service.UpdateBotAnswerHistory(r.Context(), id, params.Answer, params.TokensUsed)
	if err != nil {
		return botAnswerHistoryRecordResponse{}, dto.WrapError(err, "Failed to update bot answer history")
	}
	return botAnswerHistoryRecord(history), nil
}

func (h *BotAnswerHistoryHandler) DeleteBotAnswerHistory(r *http.Request, _ apicontract.NoBody) (apicontract.NoBody, error) {
	id, err := positiveInt32Param(r, "id")
	if err != nil {
		return apicontract.NoBody{}, err
	}
	if err := h.service.DeleteBotAnswerHistory(r.Context(), id); err != nil {
		return apicontract.NoBody{}, dto.WrapError(err, "Failed to delete bot answer history")
	}
	return apicontract.NoBody{}, nil
}

func (h *BotAnswerHistoryHandler) getBotAnswerHistoryCountByBotUUID(r *http.Request, _ apicontract.NoBody) (countHTTPResponse, error) {
	botUUID := mux.Vars(r)["bot_uuid"]
	count, err := h.service.GetBotAnswerHistoryCountByBotUUID(r.Context(), botUUID)
	if err != nil {
		return countHTTPResponse{}, dto.WrapError(err, "Failed to get bot answer history count")
	}
	return countHTTPResponse{Count: count}, nil
}

func (h *BotAnswerHistoryHandler) GetBotAnswerHistoryCountByUserID(r *http.Request, _ apicontract.NoBody) (countHTTPResponse, error) {
	userID, err := authenticatedUserID(r)
	if err != nil {
		return countHTTPResponse{}, err
	}
	count, err := h.service.GetBotAnswerHistoryCountByUserID(r.Context(), userID)
	if err != nil {
		return countHTTPResponse{}, dto.WrapError(err, "Failed to get bot answer history count")
	}
	return countHTTPResponse{Count: count}, nil
}

func (h *BotAnswerHistoryHandler) GetLatestBotAnswerHistoryByBotUUID(r *http.Request, _ apicontract.NoBody) ([]botAnswerHistoryResponse, error) {
	botUUID := mux.Vars(r)["bot_uuid"]
	limit, err := httpx.ParseLimit(r, 1)
	if err != nil {
		return nil, err
	}
	history, err := h.service.GetLatestBotAnswerHistoryByBotUUID(r.Context(), svc.LatestBotAnswerHistoryQuery{BotUUID: botUUID, Limit: limit})
	if err != nil {
		return nil, dto.WrapError(err, "Failed to get latest bot answer history")
	}
	return botAnswerHistoryDetails(history, func(row svc.LatestBotAnswerHistory) svc.BotAnswerHistoryDetail {
		return svc.BotAnswerHistoryDetail(row)
	}), nil
}
