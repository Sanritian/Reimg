//go:build vips

package jobexec

import (
	"bytes"
	"strings"
	"testing"

	"github.com/benerages/pixsheaf/internal/jobproto"
)

// TestVectorModesInsideJobSandbox exercises the actual seccomp, Landlock,
// rlimit, and execve restrictions, not just an in-process encoder call.
func TestVectorModesInsideJobSandbox(t *testing.T) {
	for _, mode := range []string{"color", "mono", "pixel"} {
		req := jobproto.Request{
			Op:             jobproto.OpProcess,
			MaxOutputBytes: 1 << 20,
			Pipeline:       []byte(`{"version":1,"steps":[{"op":"convert","params":{"format":"svg","vectorMode":"` + mode + `"}}]}`),
		}
		resp, out, err := limitedRunner(t, 1024).Run(t.Context(), req, samplePNG(t))
		if err != nil {
			t.Fatalf("%s: %v", mode, err)
		}
		if resp.Error != nil {
			t.Fatalf("%s: %s: %s", mode, resp.Error.Code, resp.Error.Message)
		}
		if resp.Output == nil || resp.Output.Format != "svg" || !bytes.HasPrefix(out, []byte("<svg ")) || !bytes.HasSuffix(out, []byte("</svg>\n")) {
			t.Errorf("%s: response = %+v, output %.100q", mode, resp, out)
		}
		if strings.Contains(string(out), "<script") {
			t.Errorf("%s: unsafe SVG output", mode)
		}
	}
}

func TestVectorOutputLimitInsideJobSandbox(t *testing.T) {
	req := jobproto.Request{
		Op:             jobproto.OpProcess,
		MaxOutputBytes: 1,
		Pipeline:       []byte(`{"version":1,"steps":[{"op":"convert","params":{"format":"svg"}}]}`),
	}
	resp, _, err := limitedRunner(t, 1024).Run(t.Context(), req, samplePNG(t))
	if err != nil {
		t.Fatal(err)
	}
	if resp.Error == nil || resp.Error.Code != jobproto.CodeTooLarge {
		t.Fatalf("response = %+v, want %s", resp, jobproto.CodeTooLarge)
	}
}
