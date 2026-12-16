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

type AdminHandler struct {
	service          *svc.AuthUserService
	sessionSvc       *svc.SessionAdminQueryService
	defaultRateLimit int32
}

func NewAdminHandler(service *svc.AuthUserService, sessionSvc *svc.SessionAdminQueryService, defaultRateLimit int32) *AdminHandler {
	return &AdminHandler{
		service:          service,
		sessionSvc:       sessionSvc,
		defaultRateLimit: defaultRateLimit,
	}
}

// RegisterRoutes installs the admin routes on a router mounted at /admin.
// registry must be the matching Prefixed("/admin") view.
func (h *AdminHandler) RegisterRoutes(router *mux.Router, registry *apicontract.Registry) {
	op := func(method, path, operationID, summary string, status int, parameters ...apicontract.Parameter) apicontract.Operation {
		return apicontract.Operation{Method: method, Path: path, OperationID: operationID, Summary: summary,
			Tags: []string{"Admin users"}, SuccessStatus: status, Security: apicontract.BearerAuth(), Parameters: parameters}
	}
	email := apicontract.StringPathParameter("email")
	maxPageSize := validation.MaxPageSize
	apicontract.RegisterJSON(router, registry, op(http.MethodPost, "/users", "createAdminUser", "Create a user", http.StatusCreated), h.CreateUser)
	apicontract.RegisterJSON(router, registry, op(http.MethodPut, "/users", "updateAdminUser", "Update a user", http.StatusOK), h.UpdateUser)
	apicontract.RegisterJSON(router, registry, op(http.MethodPost, "/rate_limit", "updateUserRateLimit", "Update a user rate limit", http.StatusOK), h.UpdateRateLimit)
	apicontract.RegisterJSON(router, registry, op(http.MethodPost, "/user_approval", "updateUserApproval", "Approve or revoke a user", http.StatusOK), h.UpdateUserApproval)
	apicontract.RegisterJSON(router, registry, op(http.MethodPost, "/user_stats", "getUserStats", "Get user statistics", http.StatusOK), h.UserStatHandler)
	apicontract.RegisterJSON(router, registry, op(http.MethodGet, "/user_analysis/{email}", "getUserAnalysis", "Get user analysis", http.StatusOK, email), h.UserAnalysisHandler)
	apicontract.RegisterJSON(router, registry, op(http.MethodGet, "/user_session_history/{email}", "getUserSessionHistory", "Get user session history", http.StatusOK,
		email, apicontract.IntegerQueryParameter("limit", 1, &maxPageSize), apicontract.IntegerQueryParameter("offset", 0, nil)), h.UserSessionHistoryHandler)
	apicontract.RegisterJSON(router, registry, op(http.MethodGet, "/session_messages/{sessionUuid}", "getAdminSessionMessages", "Get messages for a session", http.StatusOK,
		apicontract.UUIDPathParameter("sessionUuid")), h.SessionMessagesHandler)
}

func (h *AdminHandler) CreateUser(r *http.Request, request createAuthUserRequest) (adminCreatedUserHTTPResponse, error) {
	user, err := h.service.CreateAuthUser(r.Context(), request.input())
	if err != nil {
		return adminCreatedUserHTTPResponse{}, dto.WrapError(err, "Failed to create user")
	}
	return adminCreatedUserResponse(user), nil
}

func (h *AdminHandler) UpdateUser(r *http.Request, request updateAuthUserRequest) (updatedUserHTTPResponse, error) {
	user, err := h.service.UpdateAuthUserByEmail(r.Context(), request.emailInput())
	if err != nil {
		return updatedUserHTTPResponse{}, dto.WrapError(dto.MapDatabaseError(err), "Failed to update user")
	}
	return updatedUserResponse(user.FirstName, user.LastName, user.Email), nil
}

func (h *AdminHandler) UserStatHandler(r *http.Request, pagination pageRequest) (userStatsPageHTTPResponse, error) {
	userStatsRows, total, err := h.service.GetUserStats(r.Context(), svc.PageRequest{Page: pagination.Page, Size: pagination.Size}, h.defaultRateLimit)
	if err != nil {
		return userStatsPageHTTPResponse{}, dto.WrapError(dto.MapDatabaseError(err), "Failed to get user stats")
	}

	data := make([]UserStat, len(userStatsRows))
	for i, v := range userStatsRows {
		var avg int64
		if v.TotalChatMessages3Days > 0 {
			avg = v.TotalTokenCount3Days / v.TotalChatMessages3Days
		}
		data[i] = UserStat{
			Email:                            v.UserEmail,
			FirstName:                        v.FirstName,
			LastName:                         v.LastName,
			TotalChatMessages:                v.TotalChatMessages,
			TotalChatMessagesTokenCount:      v.TotalTokenCount,
			TotalChatMessages3Days:           v.TotalChatMessages3Days,
			TotalChatMessages3DaysTokenCount: v.TotalTokenCount3Days,
			AvgChatMessages3DaysTokenCount:   avg,
			RateLimit:                        v.RateLimit,
			IsApproved:                       v.IsApproved,
		}
	}

	return userStatsPageHTTPResponse{Items: data, Total: total, Limit: pagination.Size, Offset: (pagination.Page - 1) * pagination.Size}, nil
}

func (h *AdminHandler) UpdateRateLimit(r *http.Request, rateLimitRequest RateLimitRequest) (rateHTTPResponse, error) {
	rate, err := h.service.UpdateAuthUserRateLimitByEmail(r.Context(), rateLimitRequest.Email, rateLimitRequest.RateLimit)
	if err != nil {
		return rateHTTPResponse{}, dto.WrapError(dto.MapDatabaseError(err), "Failed to update rate limit")
	}
	return rateHTTPResponse{Rate: rate}, nil
}

func (h *AdminHandler) UpdateUserApproval(r *http.Request, req UserApprovalRequest) (userApprovalHTTPResponse, error) {
	if req.Email == "" {
		return userApprovalHTTPResponse{}, dto.ErrValidationInvalidInput("email is required")
	}
	approved, err := h.service.UpdateAuthUserApprovalByEmail(r.Context(), req.Email, req.Approved)
	if err != nil {
		return userApprovalHTTPResponse{}, dto.WrapError(dto.MapDatabaseError(err), "Failed to update user approval")
	}
	return userApprovalHTTPResponse{Email: req.Email, Approved: approved}, nil
}

func (h *AdminHandler) UserAnalysisHandler(r *http.Request, _ apicontract.NoBody) (*svc.UserAnalysisData, error) {
	email := mux.Vars(r)["email"]
	if email == "" {
		return nil, dto.ErrValidationInvalidInput("Email parameter is required")
	}

	analysisData, err := h.service.GetUserAnalysis(r.Context(), email, h.defaultRateLimit)
	if err != nil {
		return nil, dto.WrapError(err, "Failed to get user analysis")
	}
	return analysisData, nil
}

func (h *AdminHandler) UserSessionHistoryHandler(r *http.Request, _ apicontract.NoBody) (sessionHistoryPageHTTPResponse, error) {
	email := mux.Vars(r)["email"]
	if email == "" {
		return sessionHistoryPageHTTPResponse{}, dto.ErrValidationInvalidInput("Email parameter is required")
	}
	page, err := httpx.ParsePage(r)
	if err != nil {
		return sessionHistoryPageHTTPResponse{}, err
	}

	pageRequest := svc.PageRequest{Page: page.Offset/page.Limit + 1, Size: page.Limit}
	sessionHistory, total, err := h.service.GetUserSessionHistory(r.Context(), svc.UserSessionHistoryQuery{Email: email, Page: pageRequest})
	if err != nil {
		return sessionHistoryPageHTTPResponse{}, dto.WrapError(err, "Failed to get user session history")
	}
	return sessionHistoryPageHTTPResponse{Items: sessionHistory, Total: total, Limit: page.Limit, Offset: page.Offset}, nil
}

func (h *AdminHandler) SessionMessagesHandler(r *http.Request, _ apicontract.NoBody) ([]adminMessageHTTPResponse, error) {
	sessionUuid := mux.Vars(r)["sessionUuid"]
	if sessionUuid == "" {
		return nil, dto.ErrValidationInvalidInput("Session UUID parameter is required")
	}

	messages, err := h.sessionSvc.Messages(r.Context(), sessionUuid)
	if err != nil {
		return nil, dto.WrapError(err, "Failed to get session messages")
	}

	return mapSlice(messages, adminMessageResponse), nil
}
