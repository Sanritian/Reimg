package httpapi

import (
	"net/http"
	"net/http/httptest"
	"net/netip"
	"testing"
)

func TestSameOriginForwardedHost(t *testing.T) {
	trusted := newClientIdentifier([]netip.Prefix{netip.MustParsePrefix("172.16.0.0/12")})
	req := httptest.NewRequest(http.MethodPost, "http://127.0.0.1:8080/api/v1/jobs", nil)
	req.RemoteAddr = "172.18.0.1:12345"
	req.Header.Set("Origin", "https://reimg.example")
	req.Header.Set("X-Original-Host", "reimg.example")
	if !sameOriginForwarded(req, trusted) {
		t.Fatal("trusted forwarded host rejected")
	}
	if sameOriginForwarded(req, clientIdentifier{}) {
		t.Fatal("untrusted forwarded host accepted")
	}
	req.Header.Set("Origin", "https://evil.example")
	if sameOriginForwarded(req, trusted) {
		t.Fatal("mismatched origin accepted")
	}
}
