//go:build vips

package imaging

import (
	"testing"

	"github.com/benerages/pixsheaf/internal/format"
)

// Every raster output needs a saver. SVG is dispatched to the Rust serializer
// before the libvips saver lookup; ICO has a Go encoder behind its saver ID.
func TestSaveFormatsCoverOutputs(t *testing.T) {
	custom := map[string]bool{"svg": true}
	for _, f := range format.Outputs() {
		if custom[f] {
			continue
		}
		if _, ok := saveFormats[f]; !ok {
			t.Errorf("output format %q has no saver", f)
		}
	}
	if len(saveFormats)+len(custom) != len(format.Outputs()) {
		t.Errorf("%d savers plus %d custom encoders for %d output formats", len(saveFormats), len(custom), len(format.Outputs()))
	}
}
