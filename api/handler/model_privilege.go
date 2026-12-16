package handler

import (
	"database/sql"
	"errors"
	"net/http"

	"github.com/gorilla/mux"
	"github.com/swuecho/chat_backend/apicontract"
	"github.com/swuecho/chat_backend/dto"
	"github.com/swuecho/chat_backend/svc"
)

type UserChatModelPrivilegeHandler struct {
	service *svc.ChatModelPrivilegeService
}

func NewUserChatModelPrivilegeHandler(service *svc.ChatModelPrivilegeService) *UserChatModelPrivilegeHandler {
	return &UserChatModelPrivilegeHandler{service: service}
}

func (h *UserChatModelPrivilegeHandler) Register(r *mux.Router, registry *apicontract.Registry) {
	op := func(method, path, operationID, summary string, status int, parameters ...apicontract.Parameter) apicontract.Operation {
		return apicontract.Operation{Method: method, Path: path, OperationID: operationID, Summary: summary,
			Tags: []string{"Admin model privileges"}, SuccessStatus: status, Security: apicontract.BearerAuth(), Parameters: parameters}
	}
	id := apicontract.PositiveIntegerPathParameter("id")
	apicontract.RegisterJSON(r, registry, op(http.MethodGet, "/admin/user_chat_model_privilege", "listUserChatModelPrivileges", "List user model privileges", http.StatusOK), h.ListUserChatModelPrivileges)
	apicontract.RegisterJSON(r, registry, op(http.MethodPost, "/admin/user_chat_model_privilege", "createUserChatModelPrivilege", "Create a user model privilege", http.StatusOK), h.CreateUserChatModelPrivilege)
	apicontract.RegisterJSON(r, registry, op(http.MethodDelete, "/admin/user_chat_model_privilege/{id}", "deleteUserChatModelPrivilege", "Delete a user model privilege", http.StatusNoContent, id), h.DeleteUserChatModelPrivilege)
	apicontract.RegisterJSON(r, registry, op(http.MethodPut, "/admin/user_chat_model_privilege/{id}", "updateUserChatModelPrivilege", "Update a user model privilege", http.StatusOK, id), h.UpdateUserChatModelPrivilege)
}

func (h *UserChatModelPrivilegeHandler) ListUserChatModelPrivileges(r *http.Request, _ apicontract.NoBody) ([]svc.ChatModelPrivilege, error) {
	output, err := h.service.List(r.Context())
	if err != nil {
		return nil, dto.WrapError(err, "failed to list user chat model privileges")
	}
	return output, nil
}

func (h *UserChatModelPrivilegeHandler) CreateUserChatModelPrivilege(r *http.Request, request chatModelPrivilegeRequest) (svc.ChatModelPrivilege, error) {
	if request.UserEmail == "" {
		return svc.ChatModelPrivilege{}, dto.ErrValidationInvalidInput("user email is required")
	}

	output, err := h.service.Create(r.Context(), svc.ChatModelPrivilege{
		UserEmail: request.UserEmail, ChatModelName: request.ChatModelName, RateLimit: request.RateLimit,
	})
	if err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return svc.ChatModelPrivilege{}, dto.ErrResourceNotFound("chat model privilege")
		}
		return svc.ChatModelPrivilege{}, dto.WrapError(err, "failed to create user chat model privilege")
	}
	return output, nil
}

func (h *UserChatModelPrivilegeHandler) UpdateUserChatModelPrivilege(r *http.Request, request chatModelPrivilegeRequest) (svc.ChatModelPrivilege, error) {
	id, err := positiveInt32Param(r, "id")
	if err != nil {
		return svc.ChatModelPrivilege{}, err
	}

	userID, err := authenticatedUserID(r)
	if err != nil {
		return svc.ChatModelPrivilege{}, err
	}

	output, err := h.service.Update(r.Context(), id, request.RateLimit, userID, request.UserEmail, request.ChatModelName)
	if err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return svc.ChatModelPrivilege{}, dto.ErrResourceNotFound("chat model privilege")
		}
		return svc.ChatModelPrivilege{}, dto.WrapError(err, "failed to update user chat model privilege")
	}
	return output, nil
}

func (h *UserChatModelPrivilegeHandler) DeleteUserChatModelPrivilege(r *http.Request, _ apicontract.NoBody) (apicontract.NoBody, error) {
	id, err := positiveInt32Param(r, "id")
	if err != nil {
		return apicontract.NoBody{}, err
	}

	if err := h.service.Delete(r.Context(), id); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return apicontract.NoBody{}, dto.ErrResourceNotFound("chat model privilege")
		}
		return apicontract.NoBody{}, dto.WrapError(err, "failed to delete user chat model privilege")
	}
	return apicontract.NoBody{}, nil
}
