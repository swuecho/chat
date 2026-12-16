package apicontract_test

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/gorilla/mux"
	"github.com/swuecho/chat_backend/apicontract"
)

type createWidgetRequest struct {
	Name string `json:"name" jsonschema:"required,minLength=1,maxLength=20"`
}

func (r *createWidgetRequest) Validate() error {
	if strings.TrimSpace(r.Name) == "" {
		return fmt.Errorf("name is required")
	}
	return nil
}

type widgetResponse struct {
	ID   string `json:"id" jsonschema:"format=uuid"`
	Name string `json:"name"`
}

type uploadRequest struct {
	File apicontract.BinaryBody `json:"file" jsonschema:"required,format=binary"`
}

func TestRegisterJSONUsesTypedRuntimePipelineAndDocument(t *testing.T) {
	registry := apicontract.NewRegistry(apicontract.Info{Title: "Test", Version: "1"}, apicontract.WithPathPrefix("/api"))
	router := mux.NewRouter()
	apicontract.RegisterJSON(router, registry, apicontract.Operation{
		Method: http.MethodPost, Path: "/widgets", OperationID: "createWidget",
		SuccessStatus: http.StatusCreated,
	}, func(_ *http.Request, input createWidgetRequest) (widgetResponse, error) {
		return widgetResponse{ID: "00000000-0000-0000-0000-000000000001", Name: input.Name}, nil
	})

	request := httptest.NewRequest(http.MethodPost, "/widgets", strings.NewReader(`{"name":"desk"}`))
	response := httptest.NewRecorder()
	router.ServeHTTP(response, request)
	if response.Code != http.StatusCreated {
		t.Fatalf("status = %d, body = %s", response.Code, response.Body.String())
	}

	document, err := registry.MarshalJSON()
	if err != nil {
		t.Fatal(err)
	}
	var decoded map[string]any
	if err := json.Unmarshal(document, &decoded); err != nil {
		t.Fatal(err)
	}
	paths := decoded["paths"].(map[string]any)
	operation := paths["/api/widgets"].(map[string]any)["post"].(map[string]any)
	if operation["operationId"] != "createWidget" {
		t.Fatalf("operationId = %v", operation["operationId"])
	}
	components := decoded["components"].(map[string]any)["schemas"].(map[string]any)
	requestSchema := components["createWidgetRequest"].(map[string]any)
	properties := requestSchema["properties"].(map[string]any)
	if properties["name"].(map[string]any)["maxLength"] != float64(20) {
		t.Fatalf("request constraint missing: %s", document)
	}
	if _, ok := components["widgetResponse"]; !ok {
		t.Fatalf("response component missing: %s", document)
	}
}

func TestRegisterJSONRejectsUnknownFieldsBeforeHandler(t *testing.T) {
	registry := apicontract.NewRegistry(apicontract.Info{Title: "Test", Version: "1"})
	router := mux.NewRouter()
	called := false
	apicontract.RegisterJSON(router, registry, apicontract.Operation{
		Method: http.MethodPost, Path: "/widgets", OperationID: "createWidget", SuccessStatus: http.StatusCreated,
	}, func(_ *http.Request, input createWidgetRequest) (widgetResponse, error) {
		called = true
		return widgetResponse{Name: input.Name}, nil
	})

	request := httptest.NewRequest(http.MethodPost, "/widgets", strings.NewReader(`{"name":"desk","unknown":true}`))
	response := httptest.NewRecorder()
	router.ServeHTTP(response, request)
	if called {
		t.Fatal("handler called for invalid request")
	}
	if response.Code != http.StatusBadRequest {
		t.Fatalf("status = %d, body = %s", response.Code, response.Body.String())
	}
}

func TestRegisterJSONSupportsBodylessOperations(t *testing.T) {
	registry := apicontract.NewRegistry(apicontract.Info{Title: "Test", Version: "1"})
	router := mux.NewRouter()
	apicontract.RegisterJSON(router, registry, apicontract.Operation{
		Method: http.MethodDelete, Path: "/widgets/{id}", OperationID: "deleteWidget", SuccessStatus: http.StatusNoContent,
	}, func(_ *http.Request, _ apicontract.NoBody) (apicontract.NoBody, error) {
		return apicontract.NoBody{}, nil
	})

	request := httptest.NewRequest(http.MethodDelete, "/widgets/1", nil)
	response := httptest.NewRecorder()
	router.ServeHTTP(response, request)
	if response.Code != http.StatusNoContent || response.Body.Len() != 0 {
		t.Fatalf("status = %d, body = %q", response.Code, response.Body.String())
	}
	document, err := registry.MarshalJSON()
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(string(document), "requestBody") {
		t.Fatalf("bodyless operation documented a request body: %s", document)
	}
}

func TestDocumentJSONSupportsMultipartAndBinaryMedia(t *testing.T) {
	registry := apicontract.NewRegistry(apicontract.Info{Title: "Test", Version: "1"})
	apicontract.DocumentJSON[uploadRequest, apicontract.BinaryBody](registry, apicontract.Operation{
		Method: http.MethodPost, Path: "/files", OperationID: "uploadFile", SuccessStatus: http.StatusCreated,
		RequestContentType: "multipart/form-data", ResponseContentType: "application/octet-stream",
	})

	document, err := registry.MarshalJSON()
	if err != nil {
		t.Fatal(err)
	}
	var decoded map[string]any
	if err := json.Unmarshal(document, &decoded); err != nil {
		t.Fatal(err)
	}
	operation := decoded["paths"].(map[string]any)["/files"].(map[string]any)["post"].(map[string]any)
	requestContent := operation["requestBody"].(map[string]any)["content"].(map[string]any)
	if _, ok := requestContent["multipart/form-data"]; !ok {
		t.Fatalf("multipart request content missing: %s", document)
	}
	response := operation["responses"].(map[string]any)["201"].(map[string]any)
	responseContent := response["content"].(map[string]any)
	binarySchema := responseContent["application/octet-stream"].(map[string]any)["schema"].(map[string]any)
	if binarySchema["format"] != "binary" {
		t.Fatalf("binary response schema missing: %s", document)
	}
}

func TestScalarHandlerLoadsGeneratedDocument(t *testing.T) {
	request := httptest.NewRequest(http.MethodGet, "/api/docs", nil)
	response := httptest.NewRecorder()
	apicontract.ScalarHandler().ServeHTTP(response, request)
	if response.Code != http.StatusOK {
		t.Fatalf("status = %d", response.Code)
	}
	body := response.Body.String()
	for _, expected := range []string{"@scalar/api-reference", "url: '/api/openapi.json'"} {
		if !strings.Contains(body, expected) {
			t.Fatalf("Scalar page does not contain %q", expected)
		}
	}
}

type rawPayloadResponse struct {
	Data json.RawMessage `json:"data"`
}

func TestRawMessageFieldsAreNotBooleanSchemas(t *testing.T) {
	registry := apicontract.NewRegistry(apicontract.Info{Title: "Test", Version: "1"})
	router := mux.NewRouter()
	apicontract.RegisterJSON(router, registry, apicontract.Operation{
		Method: http.MethodGet, Path: "/raw", OperationID: "getRaw", SuccessStatus: http.StatusOK,
	}, func(_ *http.Request, _ apicontract.NoBody) (rawPayloadResponse, error) {
		return rawPayloadResponse{}, nil
	})

	document, err := registry.MarshalJSON()
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(string(document), `"data": true`) {
		t.Fatalf("json.RawMessage reflected as a boolean schema, which client generators drop:\n%s", document)
	}
}

func TestPrefixedRegistryDocumentsMountedPath(t *testing.T) {
	registry := apicontract.NewRegistry(apicontract.Info{Title: "Test", Version: "1"}, apicontract.WithPathPrefix("/api"))
	router := mux.NewRouter()
	admin := router.PathPrefix("/api/admin").Subrouter()
	apicontract.RegisterJSON(admin, registry.Prefixed("/admin"), apicontract.Operation{
		Method: http.MethodGet, Path: "/widgets", OperationID: "listAdminWidgets", SuccessStatus: http.StatusOK,
	}, func(_ *http.Request, _ apicontract.NoBody) ([]widgetResponse, error) {
		return []widgetResponse{}, nil
	})

	response := httptest.NewRecorder()
	router.ServeHTTP(response, httptest.NewRequest(http.MethodGet, "/api/admin/widgets", nil))
	if response.Code != http.StatusOK {
		t.Fatalf("status = %d, body = %s", response.Code, response.Body.String())
	}
	paths := registry.Document().Paths
	if _, ok := paths["/api/admin/widgets"]["get"]; !ok {
		t.Fatalf("mounted path missing from document: %v", paths)
	}
}

func TestSetStatusSelectsDeclaredAlternativeStatus(t *testing.T) {
	registry := apicontract.NewRegistry(apicontract.Info{Title: "Test", Version: "1"})
	router := mux.NewRouter()
	apicontract.RegisterJSON(router, registry, apicontract.Operation{
		Method: http.MethodPost, Path: "/widgets", OperationID: "createWidget",
		SuccessStatus: http.StatusCreated, AlternativeStatuses: []int{http.StatusOK},
	}, func(r *http.Request, input createWidgetRequest) (widgetResponse, error) {
		switch input.Name {
		case "existing":
			apicontract.SetStatus(r, http.StatusOK)
		case "bogus":
			apicontract.SetStatus(r, http.StatusAccepted)
		}
		return widgetResponse{Name: input.Name}, nil
	})

	for name, want := range map[string]int{"new": http.StatusCreated, "existing": http.StatusOK, "bogus": http.StatusInternalServerError} {
		response := httptest.NewRecorder()
		router.ServeHTTP(response, httptest.NewRequest(http.MethodPost, "/widgets", strings.NewReader(`{"name":"`+name+`"}`)))
		if response.Code != want {
			t.Fatalf("%s: status = %d, want %d", name, response.Code, want)
		}
	}
	responses := registry.Document().Paths["/widgets"]["post"].Responses
	for _, status := range []string{"200", "201"} {
		if responses[status].Content == nil {
			t.Fatalf("response %s not documented with a body: %v", status, responses)
		}
	}
}

func TestSetCookieAddsResponseHeader(t *testing.T) {
	registry := apicontract.NewRegistry(apicontract.Info{Title: "Test", Version: "1"})
	router := mux.NewRouter()
	apicontract.RegisterJSON(router, registry, apicontract.Operation{
		Method: http.MethodPost, Path: "/logout", OperationID: "logout", SuccessStatus: http.StatusOK,
	}, func(r *http.Request, _ apicontract.NoBody) (apicontract.NoBody, error) {
		apicontract.SetCookie(r, &http.Cookie{Name: "session", Value: "", MaxAge: -1})
		return apicontract.NoBody{}, nil
	})

	response := httptest.NewRecorder()
	router.ServeHTTP(response, httptest.NewRequest(http.MethodPost, "/logout", nil))
	if got := response.Header().Get("Set-Cookie"); !strings.HasPrefix(got, "session=") {
		t.Fatalf("Set-Cookie = %q", got)
	}
}
