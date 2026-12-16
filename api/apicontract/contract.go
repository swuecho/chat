// Package apicontract couples HTTP route registration with the request and
// response types used to produce the service's OpenAPI document.
package apicontract

import (
	"context"
	"fmt"
	"net/http"
	"reflect"
	"strings"

	"github.com/gorilla/mux"
	"github.com/swuecho/chat_backend/httpx"
)

// NoBody marks an operation that has no JSON request body or response body.
type NoBody struct{}

// BinaryBody documents an opaque binary request or response body.
type BinaryBody []byte

// Operation describes the HTTP-specific metadata that cannot be inferred from
// Go request and response types.
type Operation struct {
	Method        string
	Path          string
	OperationID   string
	Summary       string
	Description   string
	Tags          []string
	SuccessStatus int
	// AlternativeStatuses lists other 2xx statuses a handler may select with
	// SetStatus. Each is documented with the same response body as
	// SuccessStatus.
	AlternativeStatuses []int
	Parameters          []Parameter
	Security            []map[string][]string
	RequestContentType  string
	ResponseContentType string
}

// Parameter documents a path, query, or header parameter.
type Parameter struct {
	Name        string
	In          string
	Description string
	Required    bool
	Schema      map[string]any
}

// UUIDPathParameter describes a required UUID path segment.
func UUIDPathParameter(name string) Parameter {
	return Parameter{Name: name, In: "path", Required: true, Schema: map[string]any{"type": "string", "format": "uuid"}}
}

// PositiveIntegerPathParameter describes a required positive integer path segment.
func PositiveIntegerPathParameter(name string) Parameter {
	return Parameter{Name: name, In: "path", Required: true, Schema: map[string]any{"type": "integer", "minimum": 1}}
}

// StringPathParameter describes a required string path segment.
func StringPathParameter(name string) Parameter {
	return Parameter{Name: name, In: "path", Required: true, Schema: map[string]any{"type": "string"}}
}

// IntegerQueryParameter describes an optional bounded integer query value.
func IntegerQueryParameter(name string, minimum int, maximum *int) Parameter {
	schema := map[string]any{"type": "integer", "minimum": minimum}
	if maximum != nil {
		schema["maximum"] = *maximum
	}
	return Parameter{Name: name, In: "query", Schema: schema}
}

// StringQueryParameter describes an optional string query value.
func StringQueryParameter(name string, allowedValues ...string) Parameter {
	schema := map[string]any{"type": "string"}
	if len(allowedValues) > 0 {
		schema["enum"] = allowedValues
	}
	return Parameter{Name: name, In: "query", Schema: schema}
}

// BearerAuth requires the standard bearer authentication scheme configured on
// the registry.
func BearerAuth() []map[string][]string {
	return []map[string][]string{{"bearerAuth": {}}}
}

// Handler is a typed JSON transport handler. HTTP authentication and route
// parameter extraction remain available through the request.
type Handler[Input, Output any] func(*http.Request, Input) (Output, error)

// RegisterJSON installs the runtime handler and records the same input/output
// types in the OpenAPI registry. Invalid or duplicate contracts panic during
// startup, like an invalid Gorilla Mux route declaration.
func RegisterJSON[Input, Output any](router *mux.Router, registry *Registry, op Operation, handler Handler[Input, Output]) {
	if err := addOperation[Input, Output](registry, op); err != nil {
		panic(err)
	}

	router.HandleFunc(op.Path, httpx.Adapt(func(w http.ResponseWriter, r *http.Request) error {
		var input Input
		if !isNoBody[Input]() {
			if err := httpx.DecodeJSON(r, &input); err != nil {
				return err
			}
		}

		state := &responseState{writer: w}
		output, err := handler(r.WithContext(context.WithValue(r.Context(), responseStateKey{}, state)), input)
		if err != nil {
			return err
		}
		status := op.SuccessStatus
		if state.status != 0 {
			if !op.allowsStatus(state.status) {
				return fmt.Errorf("api contract %s: handler selected undeclared status %d", op.OperationID, state.status)
			}
			status = state.status
		}
		if isNoBody[Output]() {
			return httpx.Status(w, status)
		}
		return httpx.JSON(w, status, output)
	})).Methods(op.Method)
}

type responseStateKey struct{}

// responseState carries the transport details a typed handler may adjust
// without access to the http.ResponseWriter.
type responseState struct {
	writer http.ResponseWriter
	status int
}

func responseStateFrom(r *http.Request) *responseState {
	state, _ := r.Context().Value(responseStateKey{}).(*responseState)
	return state
}

// SetStatus selects one of the operation's declared AlternativeStatuses (or
// SuccessStatus) for a successful response. Selecting an undeclared status
// fails the request with an internal error. Outside RegisterJSON it is a no-op.
func SetStatus(r *http.Request, status int) {
	if state := responseStateFrom(r); state != nil {
		state.status = status
	}
}

// SetCookie adds a Set-Cookie header to the response of a typed handler.
// Outside RegisterJSON it is a no-op.
func SetCookie(r *http.Request, cookie *http.Cookie) {
	if state := responseStateFrom(r); state != nil {
		http.SetCookie(state.writer, cookie)
	}
}

func (op Operation) allowsStatus(status int) bool {
	if status == op.SuccessStatus {
		return true
	}
	for _, alternative := range op.AlternativeStatuses {
		if status == alternative {
			return true
		}
	}
	return false
}

// DocumentJSON records a typed JSON operation without installing a route.
// It supports legacy handlers whose runtime behavior cannot yet be represented
// by RegisterJSON, such as endpoints with more than one success status.
func DocumentJSON[Input, Output any](registry *Registry, op Operation) {
	if err := addOperation[Input, Output](registry, op); err != nil {
		panic(err)
	}
}

func validateOperation(op Operation) error {
	if op.Method == "" || op.Path == "" || op.OperationID == "" {
		return fmt.Errorf("api contract requires method, path, and operation ID")
	}
	if !strings.HasPrefix(op.Path, "/") {
		return fmt.Errorf("api contract path %q must begin with /", op.Path)
	}
	if op.SuccessStatus < 200 || op.SuccessStatus > 299 {
		return fmt.Errorf("api contract %s success status must be 2xx", op.OperationID)
	}
	for _, status := range op.AlternativeStatuses {
		if status < 200 || status > 299 || status == op.SuccessStatus {
			return fmt.Errorf("api contract %s alternative status %d must be a distinct 2xx status", op.OperationID, status)
		}
	}
	for _, parameter := range op.Parameters {
		if parameter.Name == "" || (parameter.In != "path" && parameter.In != "query" && parameter.In != "header") {
			return fmt.Errorf("api contract %s has invalid parameter", op.OperationID)
		}
		if parameter.In == "path" && !parameter.Required {
			return fmt.Errorf("api contract %s path parameter %s must be required", op.OperationID, parameter.Name)
		}
	}
	return nil
}

func isNoBody[T any]() bool {
	t := reflect.TypeOf((*T)(nil)).Elem()
	return t == reflect.TypeOf(NoBody{})
}
