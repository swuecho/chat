package handler

import (
	"log/slog"
	"net/http"
	"os"
	"strconv"
	"strings"
	"time"

	"github.com/gorilla/mux"
	"github.com/swuecho/chat_backend/apicontract"
	"github.com/swuecho/chat_backend/auth"
	"github.com/swuecho/chat_backend/dto"
	"github.com/swuecho/chat_backend/httpx"
	"github.com/swuecho/chat_backend/middleware"
	"github.com/swuecho/chat_backend/svc"
)

// Token lifetime constants.
const (
	AccessTokenLifetime         = 30 * time.Minute
	DefaultRefreshTokenLifetime = 7 * 24 * time.Hour
	MobileRefreshTokenLifetime  = 90 * 24 * time.Hour
	RefreshTokenName            = "refresh_token"
	MobileClientHeader          = "X-Chat-Client"
	MobileClientValue           = "mobile"
)

// AuthUserHandler handles authentication HTTP requests.
type AuthUserHandler struct {
	service          *svc.AuthUserService
	jwtSecret        string
	audience         string
	defaultRateLimit int32
}

// NewAuthUserHandler creates a new AuthUserHandler.
func NewAuthUserHandler(service *svc.AuthUserService, jwtSecret, audience string, defaultRateLimit int32) *AuthUserHandler {
	return &AuthUserHandler{
		service:          service,
		jwtSecret:        jwtSecret,
		audience:         audience,
		defaultRateLimit: defaultRateLimit,
	}
}

// --- Cookie helpers ---

func isHTTPS(r *http.Request) bool {
	if r.TLS != nil || r.Header.Get("X-Forwarded-Proto") == "https" || r.Header.Get("X-Forwarded-Ssl") == "on" {
		return true
	}
	env := os.Getenv("ENV")
	if env == "" {
		env = os.Getenv("ENVIRONMENT")
	}
	if env == "" {
		env = os.Getenv("NODE_ENV")
	}
	return env == "production" || env == "prod"
}

func createSecureRefreshCookie(name, value string, maxAge int, r *http.Request) *http.Cookie {
	sameSite := http.SameSiteLaxMode
	if isHTTPS(r) {
		sameSite = http.SameSiteStrictMode
	}

	var domain string
	host := r.Host
	if host != "" && !strings.HasPrefix(host, "localhost") && !strings.HasPrefix(host, "127.0.0.1") {
		if i := strings.IndexByte(host, ':'); i >= 0 {
			domain = host[:i]
		} else {
			domain = host
		}
	}

	cookie := &http.Cookie{
		Name: name, Value: value, HttpOnly: true,
		Secure: isHTTPS(r), SameSite: sameSite, Path: "/", MaxAge: maxAge,
	}
	if domain != "" && domain != "localhost" && domain != "127.0.0.1" {
		cookie.Domain = domain
	}
	return cookie
}

func refreshTokenLifetimeForRequest(r *http.Request) time.Duration {
	if strings.EqualFold(r.Header.Get(MobileClientHeader), MobileClientValue) {
		return MobileRefreshTokenLifetime
	}
	return DefaultRefreshTokenLifetime
}

// --- Route registration ---

func (h *AuthUserHandler) Register(router *mux.Router, registry *apicontract.Registry) {
	apicontract.RegisterJSON(router, registry, apicontract.Operation{
		Method: http.MethodGet, Path: "/users", OperationID: "getCurrentUser", Summary: "Get the authenticated user",
		Tags: []string{"Authentication"}, SuccessStatus: http.StatusOK, Security: apicontract.BearerAuth(),
	}, h.GetUserByID)
	idParameter := apicontract.StringPathParameter("id")
	idParameter.Description = "Ignored; the authenticated user is updated."
	apicontract.RegisterJSON(router, registry, apicontract.Operation{
		Method: http.MethodPut, Path: "/users/{id}", OperationID: "updateCurrentUser", Summary: "Update the authenticated user",
		Tags: []string{"Authentication"}, SuccessStatus: http.StatusOK, Security: apicontract.BearerAuth(),
		Parameters: []apicontract.Parameter{idParameter},
	}, h.UpdateSelf)
	apicontract.RegisterJSON(router, registry, apicontract.Operation{
		Method: http.MethodGet, Path: "/token_10years", OperationID: "createLongLivedToken", Summary: "Create a long-lived API token",
		Tags: []string{"Authentication"}, SuccessStatus: http.StatusOK, Security: apicontract.BearerAuth(),
	}, h.ForeverToken)
}

func (h *AuthUserHandler) RegisterPublicRoutes(router *mux.Router, registry *apicontract.Registry) {
	op := func(path, operationID, summary string, status int) apicontract.Operation {
		return apicontract.Operation{Method: http.MethodPost, Path: path, OperationID: operationID, Summary: summary,
			Tags: []string{"Authentication"}, SuccessStatus: status}
	}
	apicontract.RegisterJSON(router, registry, op("/signup", "signUp", "Create an account", http.StatusCreated), h.SignUp)
	apicontract.RegisterJSON(router, registry, op("/login", "login", "Log in", http.StatusOK), h.Login)
	apicontract.RegisterJSON(router, registry, op("/auth/refresh", "refreshAccessToken", "Refresh an access token", http.StatusOK), h.RefreshToken)
	apicontract.RegisterJSON(router, registry, op("/logout", "logout", "Log out", http.StatusOK), h.Logout)
}

// --- CRUD handlers ---

func (h *AuthUserHandler) GetUserByID(r *http.Request, _ apicontract.NoBody) (authUserHTTPResponse, error) {
	userID, err := authenticatedUserID(r)
	if err != nil {
		return authUserHTTPResponse{}, err
	}
	user, err := h.service.GetAuthUserByID(r.Context(), userID)
	if err != nil {
		return authUserHTTPResponse{}, dto.ErrResourceNotFound("user")
	}
	return authUserResponse(user), nil
}

func (h *AuthUserHandler) UpdateSelf(r *http.Request, request updateAuthUserRequest) (updatedUserHTTPResponse, error) {
	userID, err := authenticatedUserID(r)
	if err != nil {
		return updatedUserHTTPResponse{}, err
	}
	user, err := h.service.UpdateAuthUser(r.Context(), request.selfInput(userID))
	if err != nil {
		return updatedUserHTTPResponse{}, dto.ErrInternalUnexpected.WithMessage("Failed to update user").WithDebugInfo(err.Error())
	}
	return updatedUserResponse(user.FirstName, user.LastName, user.Email), nil
}

// --- Auth handlers ---

type LoginParams struct {
	Email    string `json:"email"`
	Password string `json:"password"`
}

func (p *LoginParams) Validate() error {
	p.Email = strings.TrimSpace(p.Email)
	if p.Email == "" || p.Password == "" {
		return httpx.Invalid("email and password are required")
	}
	return nil
}

func (h *AuthUserHandler) SignUp(r *http.Request, params LoginParams) (dto.TokenResult, error) {
	hash, err := auth.GeneratePasswordHash(params.Password)
	if err != nil {
		slog.Error("Failed to hash password", "email", params.Email, "error", err)
		return dto.TokenResult{}, dto.ErrInternalUnexpected.WithMessage("Failed to generate password hash").WithDebugInfo(err.Error())
	}

	user, err := h.service.CreateAuthUser(r.Context(), svc.CreateAuthUserInput{
		Password: hash, Email: params.Email, Username: params.Email,
		IsApproved: false, // self-service signups wait for admin approval
	})
	if err != nil {
		slog.Error("Failed to create user", "email", params.Email, "error", err)
		return dto.TokenResult{}, dto.WrapError(err, "Failed to create user")
	}

	accessToken, err := auth.GenerateToken(user.ID, user.Role(), h.jwtSecret, h.audience, AccessTokenLifetime, auth.TokenTypeAccess)
	if err != nil {
		return dto.TokenResult{}, dto.ErrInternalUnexpected.WithMessage("Failed to generate token").WithDebugInfo(err.Error())
	}

	refreshLifetime := refreshTokenLifetimeForRequest(r)
	refreshToken, err := auth.GenerateToken(user.ID, user.Role(), h.jwtSecret, h.audience, refreshLifetime, auth.TokenTypeRefresh)
	if err != nil {
		return dto.TokenResult{}, dto.ErrInternalUnexpected.WithMessage("Failed to generate refresh token").WithDebugInfo(err.Error())
	}

	apicontract.SetCookie(r, createSecureRefreshCookie(RefreshTokenName, refreshToken, int(refreshLifetime.Seconds()), r))

	slog.Info("User signup successful", "user_id", user.ID, "email", user.Email, "action", "signup_success")

	return dto.TokenResult{AccessToken: accessToken, ExpiresIn: int(time.Now().Add(AccessTokenLifetime).Unix())}, nil
}

func (h *AuthUserHandler) Login(r *http.Request, params LoginParams) (dto.TokenResult, error) {
	user, err := h.service.Authenticate(r.Context(), params.Email, params.Password)
	if err != nil {
		slog.Warn("User login failed", "email", params.Email, "ip", r.RemoteAddr, "error", err, "action", "login_failed")
		return dto.TokenResult{}, dto.ErrAuthInvalidEmailOrPassword.WithDebugInfo(err.Error())
	}

	accessToken, err := auth.GenerateToken(user.ID, user.Role(), h.jwtSecret, h.audience, AccessTokenLifetime, auth.TokenTypeAccess)
	if err != nil {
		return dto.TokenResult{}, dto.ErrInternalUnexpected.WithMessage("Failed to generate access token").WithDebugInfo(err.Error())
	}

	refreshLifetime := refreshTokenLifetimeForRequest(r)
	refreshToken, err := auth.GenerateToken(user.ID, user.Role(), h.jwtSecret, h.audience, refreshLifetime, auth.TokenTypeRefresh)
	if err != nil {
		return dto.TokenResult{}, dto.ErrInternalUnexpected.WithMessage("Failed to generate refresh token").WithDebugInfo(err.Error())
	}

	apicontract.SetCookie(r, createSecureRefreshCookie(RefreshTokenName, refreshToken, int(refreshLifetime.Seconds()), r))

	slog.Info("User login successful", "user_id", user.ID, "email", user.Email, "action", "login_success")

	return dto.TokenResult{AccessToken: accessToken, ExpiresIn: int(time.Now().Add(AccessTokenLifetime).Unix())}, nil
}

func (h *AuthUserHandler) ForeverToken(r *http.Request, _ apicontract.NoBody) (dto.TokenResult, error) {
	lifetime := time.Duration(10*365*24) * time.Hour
	principal, err := httpx.Principal(r)
	if err != nil {
		return dto.TokenResult{}, err
	}

	token, err := auth.GenerateToken(principal.UserID, principal.Role, h.jwtSecret, h.audience, lifetime, auth.TokenTypeAccess)
	if err != nil {
		return dto.TokenResult{}, dto.ErrInternalUnexpected.WithMessage("Failed to generate token").WithDebugInfo(err.Error())
	}
	return dto.TokenResult{AccessToken: token, ExpiresIn: int(time.Now().Add(lifetime).Unix())}, nil
}

func (h *AuthUserHandler) RefreshToken(r *http.Request, _ apicontract.NoBody) (dto.TokenResult, error) {
	slog.Info("Token refresh attempt", "ip", r.RemoteAddr, "action", "refresh_attempt")

	refreshCookie, err := r.Cookie(RefreshTokenName)
	if err != nil {
		slog.Warn("Missing refresh token cookie", "ip", r.RemoteAddr, "error", err, "action", "refresh_missing_cookie")
		return dto.TokenResult{}, dto.ErrAuthInvalidCredentials.WithMessage("Missing refresh token")
	}

	result := middleware.ParseAndValidateJWT(refreshCookie.Value, auth.TokenTypeRefresh, h.jwtSecret)
	if result.Error != nil {
		slog.Warn("Invalid refresh token", "ip", r.RemoteAddr, "error", result.Error.Detail, "action", "refresh_invalid_token")
		return dto.TokenResult{}, *result.Error
	}

	userIDInt, err := strconv.ParseInt(result.UserID, 10, 32)
	if err != nil {
		return dto.TokenResult{}, dto.ErrAuthInvalidCredentials.WithMessage("Invalid user ID in token")
	}

	accessToken, err := auth.GenerateToken(int32(userIDInt), result.Role, h.jwtSecret, h.audience, AccessTokenLifetime, auth.TokenTypeAccess)
	if err != nil {
		return dto.TokenResult{}, dto.ErrInternalUnexpected.WithMessage("Failed to generate access token").WithDebugInfo(err.Error())
	}

	slog.Info("Token refresh successful", "user_id", userIDInt, "action", "refresh_success")

	return dto.TokenResult{AccessToken: accessToken, ExpiresIn: int(time.Now().Add(AccessTokenLifetime).Unix())}, nil
}

func (h *AuthUserHandler) Logout(r *http.Request, _ apicontract.NoBody) (apicontract.NoBody, error) {
	apicontract.SetCookie(r, createSecureRefreshCookie(RefreshTokenName, "", -1, r))
	return apicontract.NoBody{}, nil
}
