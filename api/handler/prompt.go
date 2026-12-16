package handler

import (
	"database/sql"
	"errors"
	"net/http"

	"github.com/gorilla/mux"
	"github.com/jackc/pgconn"
	"github.com/swuecho/chat_backend/apicontract"
	"github.com/swuecho/chat_backend/dto"
	"github.com/swuecho/chat_backend/svc"
)

type ChatPromptHandler struct {
	service *svc.ChatPromptService
}

func NewChatPromptHandler(service *svc.ChatPromptService) *ChatPromptHandler {
	return &ChatPromptHandler{service: service}
}

func (h *ChatPromptHandler) Register(router *mux.Router, registry *apicontract.Registry) {
	apicontract.RegisterJSON(router, registry, apicontract.Operation{
		Method: http.MethodPost, Path: "/chat_prompts", OperationID: "createChatPrompt", Summary: "Create or get a chat prompt",
		Description: "Creates a prompt with status 201, or returns the existing session system prompt with status 200.",
		Tags:        []string{"prompts"}, SuccessStatus: http.StatusCreated, AlternativeStatuses: []int{http.StatusOK}, Security: apicontract.BearerAuth(),
	}, h.CreateChatPrompt)
	id := apicontract.PositiveIntegerPathParameter("id")
	apicontract.RegisterJSON(router, registry, promptOperation(http.MethodGet, "/chat_prompts/users", "listUserChatPrompts", "List the authenticated user's chat prompts"), h.GetChatPromptsByUserID)
	apicontract.RegisterJSON(router, registry, promptOperation(http.MethodGet, "/chat_prompts/{id}", "getChatPromptByID", "Get a chat prompt by ID", id), h.GetChatPromptByID)
	apicontract.RegisterJSON(router, registry, promptOperation(http.MethodPut, "/chat_prompts/{id}", "updateChatPromptByID", "Update a chat prompt by ID", id), h.UpdateChatPrompt)
	apicontract.RegisterJSON(router, registry, promptOperation(http.MethodDelete, "/chat_prompts/{id}", "deleteChatPromptByID", "Delete a chat prompt by ID", id), h.DeleteChatPrompt)
	apicontract.RegisterJSON(router, registry, promptOperation(http.MethodGet, "/chat_prompts", "listChatPrompts", "List all chat prompts"), h.GetAllChatPrompts)
	apicontract.RegisterJSON(router, registry, promptUUIDOperation(http.MethodDelete, "deleteChatPrompt", "Delete a chat prompt", http.StatusOK), h.DeleteChatPromptByUUID)
	apicontract.RegisterJSON(router, registry, promptUUIDOperation(http.MethodPut, "updateChatPrompt", "Update a chat prompt", http.StatusOK), h.UpdateChatPromptByUUID)
}

// promptOperation describes the legacy integer-ID prompt routes.
func promptOperation(method, path, operationID, summary string, parameters ...apicontract.Parameter) apicontract.Operation {
	return apicontract.Operation{Method: method, Path: path, OperationID: operationID, Summary: summary,
		Tags: []string{"prompts"}, SuccessStatus: http.StatusOK, Security: apicontract.BearerAuth(), Parameters: parameters}
}

func promptUUIDOperation(method, operationID, summary string, status int) apicontract.Operation {
	return apicontract.Operation{Method: method, Path: "/uuid/chat_prompts/{uuid}", OperationID: operationID,
		Summary: summary, Tags: []string{"prompts"}, SuccessStatus: status, Security: apicontract.BearerAuth(),
		Parameters: []apicontract.Parameter{apicontract.UUIDPathParameter("uuid")}}
}

func (h *ChatPromptHandler) CreateChatPrompt(r *http.Request, request chatPromptRequest) (promptHTTPResponse, error) {
	userID, err := authenticatedUserID(r)
	if err != nil {
		return promptHTTPResponse{}, err
	}

	promptParams := svc.CreateChatPromptInput{UUID: request.UUID, ChatSessionUUID: request.ChatSessionUUID,
		Role: request.Role, Content: request.Content, TokenCount: request.TokenCount,
		UserID: userID, CreatedBy: userID, UpdatedBy: userID}

	if promptParams.ChatSessionUUID != "" && promptParams.Role == "system" {
		existingPrompt, getErr := h.service.GetOneChatPromptBySessionUUID(r.Context(), promptParams.ChatSessionUUID)
		if getErr == nil {
			apicontract.SetStatus(r, http.StatusOK)
			return promptResponse(existingPrompt), nil
		}
		if !errors.Is(getErr, sql.ErrNoRows) {
			return promptHTTPResponse{}, dto.WrapError(dto.MapDatabaseError(getErr), "Failed to check existing chat prompt")
		}
	}

	prompt, err := h.service.CreateChatPrompt(r.Context(), promptParams)
	if err != nil {
		var pgErr *pgconn.PgError
		if promptParams.ChatSessionUUID != "" && promptParams.Role == "system" &&
			errors.As(err, &pgErr) && pgErr.Code == "23505" {
			existingPrompt, getErr := h.service.GetOneChatPromptBySessionUUID(r.Context(), promptParams.ChatSessionUUID)
			if getErr == nil {
				apicontract.SetStatus(r, http.StatusOK)
				return promptResponse(existingPrompt), nil
			}
		}
		return promptHTTPResponse{}, dto.WrapError(dto.MapDatabaseError(err), "Failed to create chat prompt")
	}
	return promptResponse(prompt), nil
}

func (h *ChatPromptHandler) GetChatPromptByID(r *http.Request, _ apicontract.NoBody) (promptHTTPResponse, error) {
	id, err := positiveInt32Param(r, "id")
	if err != nil {
		return promptHTTPResponse{}, err
	}
	userID, err := authenticatedUserID(r)
	if err != nil {
		return promptHTTPResponse{}, err
	}
	prompt, err := h.service.GetChatPromptByID(r.Context(), id, userID)
	if err != nil {
		return promptHTTPResponse{}, dto.WrapError(dto.MapDatabaseError(err), "Failed to get chat prompt")
	}
	return promptResponse(prompt), nil
}

func (h *ChatPromptHandler) UpdateChatPrompt(r *http.Request, request chatPromptRequest) (promptHTTPResponse, error) {
	id, err := positiveInt32Param(r, "id")
	if err != nil {
		return promptHTTPResponse{}, err
	}
	promptParams := svc.UpdateChatPromptInput{ID: id, ChatSessionUUID: request.ChatSessionUUID,
		Role: request.Role, Content: request.Content, Score: request.Score}
	userID, err := authenticatedUserID(r)
	if err != nil {
		return promptHTTPResponse{}, err
	}
	promptParams.UserID, promptParams.UpdatedBy = userID, userID
	prompt, err := h.service.UpdateChatPrompt(r.Context(), promptParams)
	if err != nil {
		return promptHTTPResponse{}, dto.WrapError(dto.MapDatabaseError(err), "Failed to update chat prompt")
	}
	return promptResponse(prompt), nil
}

func (h *ChatPromptHandler) DeleteChatPrompt(r *http.Request, _ apicontract.NoBody) (apicontract.NoBody, error) {
	id, err := positiveInt32Param(r, "id")
	if err != nil {
		return apicontract.NoBody{}, err
	}
	userID, err := authenticatedUserID(r)
	if err != nil {
		return apicontract.NoBody{}, err
	}
	err = h.service.DeleteChatPrompt(r.Context(), svc.DeleteChatPromptCommand{ID: id, UserID: userID})
	if err != nil {
		return apicontract.NoBody{}, dto.WrapError(dto.MapDatabaseError(err), "Failed to delete chat prompt")
	}
	return apicontract.NoBody{}, nil
}

func (h *ChatPromptHandler) GetAllChatPrompts(r *http.Request, _ apicontract.NoBody) ([]promptHTTPResponse, error) {
	prompts, err := h.service.GetAllChatPrompts(r.Context())
	if err != nil {
		return nil, dto.WrapError(dto.MapDatabaseError(err), "Failed to get chat prompts")
	}
	return mapSlice(prompts, promptResponse), nil
}

func (h *ChatPromptHandler) GetChatPromptsByUserID(r *http.Request, _ apicontract.NoBody) ([]promptHTTPResponse, error) {
	userID, err := authenticatedUserID(r)
	if err != nil {
		return nil, err
	}
	prompts, err := h.service.GetChatPromptsByUserID(r.Context(), userID)
	if err != nil {
		return nil, dto.WrapError(dto.MapDatabaseError(err), "Failed to get chat prompts by user")
	}
	return mapSlice(prompts, promptResponse), nil
}

func (h *ChatPromptHandler) DeleteChatPromptByUUID(r *http.Request, _ apicontract.NoBody) (apicontract.NoBody, error) {
	idStr := mux.Vars(r)["uuid"]
	userID, err := authenticatedUserID(r)
	if err != nil {
		return apicontract.NoBody{}, err
	}
	err = h.service.DeleteChatPromptByUUID(r.Context(), svc.DeleteChatPromptByUUIDCommand{UUID: idStr, UserID: userID})
	if err != nil {
		return apicontract.NoBody{}, dto.WrapError(dto.MapDatabaseError(err), "Failed to delete chat prompt")
	}
	return apicontract.NoBody{}, nil
}

func (h *ChatPromptHandler) UpdateChatPromptByUUID(r *http.Request, simpleMsg dto.SimpleChatMessage) (promptHTTPResponse, error) {
	pathUUID := mux.Vars(r)["uuid"]
	if simpleMsg.Uuid != pathUUID {
		return promptHTTPResponse{}, dto.ErrValidationInvalidInput("request uuid must match path uuid")
	}
	userID, err := authenticatedUserID(r)
	if err != nil {
		return promptHTTPResponse{}, err
	}
	prompt, err := h.service.UpdateChatPromptByUUID(r.Context(), svc.UpdateChatPromptByUUIDCommand{UUID: simpleMsg.Uuid, Content: simpleMsg.Text, UserID: userID})
	if err != nil {
		return promptHTTPResponse{}, dto.WrapError(dto.MapDatabaseError(err), "Failed to update chat prompt")
	}
	return promptResponse(prompt), nil
}
