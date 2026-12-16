package handler

import (
	"encoding/base64"
	"encoding/json"
	"net/http"
	"strings"
	"unicode/utf8"

	"github.com/gorilla/mux"
	"github.com/swuecho/chat_backend/apicontract"
	"github.com/swuecho/chat_backend/dto"
	"github.com/swuecho/chat_backend/svc"
)

type APIKeyHandler struct{ service *svc.APIKeyService }

func NewAPIKeyHandler(service *svc.APIKeyService) *APIKeyHandler {
	return &APIKeyHandler{service: service}
}

// Register installs the API key routes on a router mounted at /admin.
// registry must be the matching Prefixed("/admin") view.
func (h *APIKeyHandler) Register(r *mux.Router, registry *apicontract.Registry) {
	op := func(method, path, operationID, summary string, status int, parameters ...apicontract.Parameter) apicontract.Operation {
		return apicontract.Operation{Method: method, Path: path, OperationID: operationID, Summary: summary,
			Tags: []string{"Admin API keys"}, SuccessStatus: status, Security: apicontract.BearerAuth(), Parameters: parameters}
	}
	id := apicontract.PositiveIntegerPathParameter("id")
	apicontract.RegisterJSON(r, registry, op(http.MethodGet, "/api-keys", "listAPIKeys", "List virtual API keys", http.StatusOK), h.list)
	apicontract.RegisterJSON(r, registry, op(http.MethodPost, "/api-keys", "createAPIKey", "Create a virtual API key", http.StatusCreated), h.create)
	apicontract.RegisterJSON(r, registry, op(http.MethodDelete, "/api-keys/{id}", "revokeAPIKey", "Revoke a virtual API key", http.StatusNoContent, id), h.revoke)
	apicontract.RegisterJSON(r, registry, op(http.MethodGet, "/api-keys/{id}/usage", "getAPIKeyUsage", "Get virtual API key usage", http.StatusOK, id), h.usage)
	apicontract.RegisterJSON(r, registry, op(http.MethodGet, "/api-keys/{id}/requests", "listAPIKeyRequests", "List gateway requests for an API key", http.StatusOK, id), h.requests)
	apicontract.RegisterJSON(r, registry, op(http.MethodGet, "/api-keys/{id}/requests/{requestId}", "getAPIKeyRequest", "Get a gateway request", http.StatusOK,
		id, apicontract.PositiveIntegerPathParameter("requestId")), h.requestDetail)
}

func (h *APIKeyHandler) list(r *http.Request, _ apicontract.NoBody) ([]svc.APIKeyView, error) {
	userID, err := authenticatedUserID(r)
	if err != nil {
		return nil, err
	}
	keys, err := h.service.List(r.Context(), userID)
	if err != nil {
		return nil, dto.ErrInternalUnexpected.WithDebugInfo(err.Error())
	}
	return keys, nil
}

func (h *APIKeyHandler) create(r *http.Request, input createAPIKeyRequest) (svc.CreatedAPIKey, error) {
	userID, err := authenticatedUserID(r)
	if err != nil {
		return svc.CreatedAPIKey{}, err
	}
	key, err := h.service.Create(r.Context(), userID, input.Name, input.expiration(), input.RequestsPerMinute)
	if err != nil {
		return svc.CreatedAPIKey{}, dto.ErrInternalUnexpected.WithDebugInfo(err.Error())
	}
	return key, nil
}

func (h *APIKeyHandler) revoke(r *http.Request, _ apicontract.NoBody) (apicontract.NoBody, error) {
	userID, err := authenticatedUserID(r)
	if err != nil {
		return apicontract.NoBody{}, err
	}
	id, err := positiveInt64Param(r, "id")
	if err != nil {
		return apicontract.NoBody{}, err
	}
	count, err := h.service.Revoke(r.Context(), id, userID)
	if err != nil {
		return apicontract.NoBody{}, dto.ErrInternalUnexpected.WithDebugInfo(err.Error())
	}
	if count == 0 {
		return apicontract.NoBody{}, dto.ErrResourceNotFound("API key")
	}
	return apicontract.NoBody{}, nil
}

func (h *APIKeyHandler) usage(r *http.Request, _ apicontract.NoBody) ([]svc.APIKeyUsage, error) {
	userID, err := authenticatedUserID(r)
	if err != nil {
		return nil, err
	}
	id, err := positiveInt64Param(r, "id")
	if err != nil {
		return nil, err
	}
	usage, err := h.service.Usage(r.Context(), id, userID)
	if err != nil {
		return nil, dto.ErrInternalUnexpected.WithDebugInfo(err.Error())
	}
	return usage, nil
}

func (h *APIKeyHandler) requests(r *http.Request, _ apicontract.NoBody) ([]gatewayRequestSummaryHTTPResponse, error) {
	userID, err := authenticatedUserID(r)
	if err != nil {
		return nil, err
	}
	keyID, err := positiveInt64Param(r, "id")
	if err != nil {
		return nil, err
	}
	requests, err := h.service.Requests(r.Context(), svc.APIKeyRequestsQuery{KeyID: keyID, UserID: userID, Limit: 100})
	if err != nil {
		return nil, dto.ErrInternalUnexpected.WithDebugInfo(err.Error())
	}
	response := make([]gatewayRequestSummaryHTTPResponse, len(requests))
	for i, record := range requests {
		response[i] = gatewayRequestSummaryHTTPResponse{ID: record.ID, RequestUUID: record.RequestUUID,
			RequestedModel: record.RequestedModel, Provider: record.Provider, Status: record.Status, Stream: record.Stream,
			PromptTokens: record.PromptTokens, CompletionTokens: record.CompletionTokens, TotalTokens: record.TotalTokens,
			LatencyMs: record.LatencyMs, RequestBytes: record.RequestBytes, ResponseBytes: record.ResponseBytes,
			RequestTruncated: record.RequestTruncated, ResponseTruncated: record.ResponseTruncated,
			CreatedAt: record.CreatedAt, CompletedAt: record.CompletedAt, RetentionUntil: record.RetentionUntil, ErrorCode: record.ErrorCode}
	}
	return response, nil
}

type capturedSample struct {
	Encoding string `json:"encoding"`
	Text     string `json:"text,omitempty"`
	Base64   string `json:"base64,omitempty"`
}

func sampleForAPI(sample []byte) capturedSample {
	if utf8.Valid(sample) && !strings.ContainsRune(string(sample), '\x00') {
		return capturedSample{Encoding: "utf-8", Text: string(sample)}
	}
	return capturedSample{Encoding: "base64", Base64: base64.StdEncoding.EncodeToString(sample)}
}

func classificationForAPI[T any](value json.RawMessage) T {
	var classification T
	if len(value) == 0 || json.Unmarshal(value, &classification) != nil {
		return classification
	}
	return classification
}

func (h *APIKeyHandler) requestDetail(r *http.Request, _ apicontract.NoBody) (gatewayRequestDetailHTTPResponse, error) {
	userID, err := authenticatedUserID(r)
	if err != nil {
		return gatewayRequestDetailHTTPResponse{}, err
	}
	keyID, err := positiveInt64Param(r, "id")
	if err != nil {
		return gatewayRequestDetailHTTPResponse{}, err
	}
	requestID, err := positiveInt64Param(r, "requestId")
	if err != nil {
		return gatewayRequestDetailHTTPResponse{}, err
	}
	record, err := h.service.RequestDetail(r.Context(), requestID, keyID, userID)
	if err != nil {
		return gatewayRequestDetailHTTPResponse{}, dto.ErrResourceNotFound("Gateway request")
	}
	return gatewayRequestDetailHTTPResponse{ID: record.ID, RequestUUID: record.RequestUUID,
		RequestedModel: record.RequestedModel, Provider: record.Provider, Status: record.Status, Stream: record.Stream,
		PromptTokens: record.PromptTokens, CompletionTokens: record.CompletionTokens, TotalTokens: record.TotalTokens,
		LatencyMs: record.LatencyMs, ProviderRequestID: record.ProviderRequestID, ErrorCode: record.ErrorCode,
		RequestBytes: record.RequestBytes, ResponseBytes: record.ResponseBytes, RequestSHA256: record.RequestSHA256,
		ResponseSHA256: record.ResponseSHA256, RequestTruncated: record.RequestTruncated, ResponseTruncated: record.ResponseTruncated,
		RequestClassification:  classificationForAPI[gatewayRequestClassification](record.RequestClassification),
		ResponseClassification: classificationForAPI[gatewayResponseClassification](record.ResponseClassification),
		CreatedAt:              record.CreatedAt, CompletedAt: record.CompletedAt, RetentionUntil: record.RetentionUntil,
		RequestCapture: sampleForAPI(record.RequestSample), ResponseCapture: sampleForAPI(record.ResponseSample)}, nil
}
