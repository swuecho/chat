package handler

import (
	"net/http"

	"github.com/gorilla/mux"
	"github.com/swuecho/chat_backend/apicontract"
	"github.com/swuecho/chat_backend/dto"
	"github.com/swuecho/chat_backend/httpx"
	"github.com/swuecho/chat_backend/svc"
	"github.com/swuecho/chat_backend/validation"
)

type ChatSnapshotHandler struct {
	Service *svc.ChatSnapshotService
}

func NewChatSnapshotHandler(service *svc.ChatSnapshotService) *ChatSnapshotHandler {
	return &ChatSnapshotHandler{Service: service}
}

func (h *ChatSnapshotHandler) Register(router *mux.Router, registry *apicontract.Registry) {
	op := func(method, path, operationID, summary string, status int, parameters ...apicontract.Parameter) apicontract.Operation {
		return apicontract.Operation{Method: method, Path: path, OperationID: operationID, Summary: summary,
			Tags: []string{"Snapshots"}, SuccessStatus: status, Security: apicontract.BearerAuth(), Parameters: parameters}
	}
	uuid := apicontract.UUIDPathParameter("uuid")
	maxPageSize := validation.MaxPageSize
	apicontract.RegisterJSON(router, registry, op(http.MethodGet, "/uuid/chat_snapshot/all", "listChatSnapshots", "List chat snapshots", http.StatusOK,
		apicontract.StringQueryParameter("type", "snapshot", "chatbot"),
		apicontract.IntegerQueryParameter("limit", 1, &maxPageSize), apicontract.IntegerQueryParameter("offset", 0, nil)), h.ChatSnapshotMetaByUserID)
	apicontract.RegisterJSON(router, registry, op(http.MethodGet, "/uuid/chat_snapshot/{uuid}", "getChatSnapshot", "Get a chat snapshot", http.StatusOK, uuid), h.GetChatSnapshot)
	apicontract.RegisterJSON(router, registry, op(http.MethodPost, "/uuid/chat_snapshot/{uuid}", "createChatSnapshot", "Create a chat snapshot", http.StatusCreated, uuid), h.CreateChatSnapshot)
	apicontract.RegisterJSON(router, registry, op(http.MethodPut, "/uuid/chat_snapshot/{uuid}", "updateChatSnapshot", "Update chat snapshot metadata", http.StatusOK, uuid), h.UpdateChatSnapshotMetaByUUID)
	apicontract.RegisterJSON(router, registry, op(http.MethodDelete, "/uuid/chat_snapshot/{uuid}", "deleteChatSnapshot", "Delete a chat snapshot", http.StatusOK, uuid), h.DeleteChatSnapshot)
	apicontract.RegisterJSON(router, registry, op(http.MethodGet, "/uuid/chat_snapshot_search", "searchChatSnapshots", "Search chat snapshots", http.StatusOK,
		apicontract.StringQueryParameter("search")), h.ChatSnapshotSearch)
	apicontract.RegisterJSON(router, registry, op(http.MethodPost, "/uuid/chat_bot/{uuid}", "createChatBot", "Create a chat bot", http.StatusCreated, uuid), h.CreateChatBot)
	apicontract.RegisterJSON(router, registry, op(http.MethodPut, "/uuid/chat_bot/{uuid}/model", "updateChatBotModel", "Update a chat bot model", http.StatusOK, uuid), h.UpdateChatBotModel)
	apicontract.RegisterJSON(router, registry, op(http.MethodPut, "/uuid/chat_bot/{uuid}/settings", "updateChatBotSettings", "Update chat bot settings", http.StatusOK, uuid), h.UpdateChatBotSettings)
}

func (h *ChatSnapshotHandler) CreateChatSnapshot(r *http.Request, _ apicontract.NoBody) (uuidHTTPResponse, error) {
	chatSessionUuid := mux.Vars(r)["uuid"]
	userID, err := authenticatedUserID(r)
	if err != nil {
		return uuidHTTPResponse{}, err
	}
	uuid, err := h.Service.CreateChatSnapshot(r.Context(), chatSessionUuid, userID)
	if err != nil {
		return uuidHTTPResponse{}, dto.WrapError(dto.MapDatabaseError(err), "Failed to create chat snapshot")
	}
	return uuidHTTPResponse{UUID: uuid}, nil
}

func (h *ChatSnapshotHandler) CreateChatBot(r *http.Request, _ apicontract.NoBody) (uuidHTTPResponse, error) {
	chatSessionUuid := mux.Vars(r)["uuid"]
	userID, err := authenticatedUserID(r)
	if err != nil {
		return uuidHTTPResponse{}, err
	}
	uuid, err := h.Service.CreateChatBot(r.Context(), chatSessionUuid, userID)
	if err != nil {
		return uuidHTTPResponse{}, dto.ErrInternalUnexpected.WithDetail("Failed to create chat bot").WithDebugInfo(err.Error())
	}
	return uuidHTTPResponse{UUID: uuid}, nil
}

func (h *ChatSnapshotHandler) UpdateChatBotSettings(r *http.Request, input updateBotSettingsRequest) (snapshotHTTPResponse, error) {
	uuid := mux.Vars(r)["uuid"]
	userID, err := authenticatedUserID(r)
	if err != nil {
		return snapshotHTTPResponse{}, err
	}

	snapshot, err := h.Service.UpdateChatBotSettings(r.Context(), svc.UpdateChatBotSettingsCommand{UUID: uuid, UserID: userID, Title: input.Title, Summary: input.Summary, Model: input.Model})
	if err != nil {
		return snapshotHTTPResponse{}, dto.ErrResourceNotFound("Bot or enabled model").WithDebugInfo(err.Error())
	}
	return snapshotResponse(snapshot), nil
}

func (h *ChatSnapshotHandler) UpdateChatBotModel(r *http.Request, input updateBotModelRequest) (snapshotHTTPResponse, error) {
	uuid := mux.Vars(r)["uuid"]
	userID, err := authenticatedUserID(r)
	if err != nil {
		return snapshotHTTPResponse{}, err
	}

	snapshot, err := h.Service.UpdateChatBotModel(r.Context(), svc.UpdateChatBotModelCommand{UUID: uuid, UserID: userID, Model: input.Model})
	if err != nil {
		return snapshotHTTPResponse{}, dto.ErrResourceNotFound("Bot or enabled model").WithDebugInfo(err.Error())
	}
	return snapshotResponse(snapshot), nil
}

func (h *ChatSnapshotHandler) GetChatSnapshot(r *http.Request, _ apicontract.NoBody) (snapshotHTTPResponse, error) {
	uuidStr := mux.Vars(r)["uuid"]
	snapshot, err := h.Service.ChatSnapshotByUUID(r.Context(), uuidStr)
	if err != nil {
		return snapshotHTTPResponse{}, dto.WrapError(dto.MapDatabaseError(err), "Failed to get chat snapshot")
	}
	return snapshotResponse(snapshot), nil
}

func (h *ChatSnapshotHandler) ChatSnapshotMetaByUserID(r *http.Request, _ apicontract.NoBody) (snapshotListHTTPResponse, error) {
	userID, err := authenticatedUserID(r)
	if err != nil {
		return snapshotListHTTPResponse{}, err
	}
	typ := r.URL.Query().Get("type")
	page, err := httpx.ParsePage(r)
	if err != nil {
		return snapshotListHTTPResponse{}, err
	}

	chatSnapshots, err := h.Service.ChatSnapshotMetaByUserID(r.Context(), svc.SnapshotPageQuery{UserID: userID, Type: typ, Page: svc.PageWindow{Limit: page.Limit, Offset: page.Offset}})
	if err != nil {
		return snapshotListHTTPResponse{}, dto.ErrInternalUnexpected.WithDetail("Failed to retrieve chat snapshots").WithDebugInfo(err.Error())
	}

	totalCount, err := h.Service.ChatSnapshotCountByUserIDAndType(r.Context(), userID, typ)
	if err != nil {
		return snapshotListHTTPResponse{}, dto.ErrInternalUnexpected.WithDetail("Failed to retrieve snapshot count").WithDebugInfo(err.Error())
	}
	data := make([]snapshotSummaryHTTPResponse, 0, len(chatSnapshots))
	for _, snapshot := range chatSnapshots {
		data = append(data, snapshotSummaryResponse(snapshot))
	}
	return snapshotListHTTPResponse{Items: data, Total: totalCount, Limit: page.Limit, Offset: page.Offset}, nil
}

func (h *ChatSnapshotHandler) UpdateChatSnapshotMetaByUUID(r *http.Request, input updateSnapshotMetadataRequest) (snapshotHTTPResponse, error) {
	uuid := mux.Vars(r)["uuid"]
	userID, err := authenticatedUserID(r)
	if err != nil {
		return snapshotHTTPResponse{}, err
	}

	if err := h.Service.UpdateChatSnapshotMetadata(r.Context(), svc.UpdateSnapshotMetadataCommand{UUID: uuid, Title: input.Title, Summary: input.Summary, UserID: userID}); err != nil {
		return snapshotHTTPResponse{}, dto.ErrInternalUnexpected.WithDetail("Failed to update chat snapshot metadata").WithDebugInfo(err.Error())
	}

	snapshot, err := h.Service.ChatSnapshotByUUID(r.Context(), uuid)
	if err != nil {
		return snapshotHTTPResponse{}, dto.ErrResourceNotFound("Chat snapshot").WithDebugInfo(err.Error())
	}
	return snapshotResponse(snapshot), nil
}

func (h *ChatSnapshotHandler) DeleteChatSnapshot(r *http.Request, _ apicontract.NoBody) (apicontract.NoBody, error) {
	uuid := mux.Vars(r)["uuid"]
	userID, err := authenticatedUserID(r)
	if err != nil {
		return apicontract.NoBody{}, err
	}
	if err := h.Service.DeleteChatSnapshot(r.Context(), uuid, userID); err != nil {
		return apicontract.NoBody{}, dto.ErrInternalUnexpected.WithDetail("Failed to delete chat snapshot").WithDebugInfo(err.Error())
	}
	return apicontract.NoBody{}, nil
}

func (h *ChatSnapshotHandler) ChatSnapshotSearch(r *http.Request, _ apicontract.NoBody) ([]snapshotSearchHTTPResponse, error) {
	search := r.URL.Query().Get("search")
	if search == "" {
		return []snapshotSearchHTTPResponse{}, nil
	}
	userID, err := authenticatedUserID(r)
	if err != nil {
		return nil, err
	}

	chatSnapshots, err := h.Service.ChatSnapshotSearch(r.Context(), userID, search)
	if err != nil {
		return nil, dto.ErrInternalUnexpected.WithDetail("Failed to search chat snapshots").WithDebugInfo(err.Error())
	}

	response := make([]snapshotSearchHTTPResponse, 0, len(chatSnapshots))
	for _, snapshot := range chatSnapshots {
		response = append(response, snapshotSearchResponse(snapshot))
	}
	return response, nil
}
