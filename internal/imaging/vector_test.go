//go:build vips

package imaging

import (
	"bytes"
	"encoding/xml"
	"errors"
	"fmt"
	goimage "image"
	"image/png"
	"io"
	"strings"
	"testing"
)

func vectorPipeline(mode string) string {
	return `{"version":1,"steps":[{"op":"convert","params":{"format":"svg","vectorMode":"` + mode + `"}}],"metadata":{"keep":true,"keepLocation":true}}`
}

func vectorInput(t *testing.T, width, height int) []byte {
	t.Helper()
	img := goimage.NewNRGBA(goimage.Rect(0, 0, width, height))
	for y := range height {
		for x := range width {
			i := img.PixOffset(x, y)
			switch {
			case x < width/2 && y < height/2:
				copy(img.Pix[i:i+4], []byte{255, 0, 0, 255})
			case x >= width/2 && y < height/2:
				copy(img.Pix[i:i+4], []byte{0, 0, 255, 128})
			default:
				// Transparent black must not become black in mono mode.
				copy(img.Pix[i:i+4], []byte{0, 0, 0, 0})
			}
		}
	}
	var buf bytes.Buffer
	if err := png.Encode(&buf, img); err != nil {
		t.Fatal(err)
	}
	return buf.Bytes()
}

type svgDocument struct {
	XMLName xml.Name `xml:"svg"`
	Width   string   `xml:"width,attr"`
	Height  string   `xml:"height,attr"`
	ViewBox string   `xml:"viewBox,attr"`
	Render  string   `xml:"shape-rendering,attr"`
	Paths   []struct {
		Fill    string `xml:"fill,attr"`
		Opacity string `xml:"fill-opacity,attr"`
		Data    string `xml:"d,attr"`
	} `xml:"path"`
}

func decodeSVG(t *testing.T, data []byte) svgDocument {
	t.Helper()
	var doc svgDocument
	if err := xml.Unmarshal(data, &doc); err != nil {
		t.Fatalf("invalid SVG XML: %v", err)
	}
	return doc
}

func TestVectorModesAndMetadata(t *testing.T) {
	in := vectorInput(t, 32, 24)
	for _, mode := range []string{"color", "mono", "pixel"} {
		out, err := Process(in, parse(t, vectorPipeline(mode)), ProcessLimits{})
		if err != nil {
			t.Fatalf("%s: %v", mode, err)
		}
		if out.Format != "svg" || out.Width != 32 || out.Height != 24 || out.Pages != 1 {
			t.Errorf("%s: output = %+v", mode, out)
		}
		text := string(out.Data)
		doc := decodeSVG(t, out.Data)
		if doc.Width != "32" || doc.Height != "24" || doc.ViewBox != "0 0 32 24" {
			t.Errorf("%s: unexpected SVG dimensions: %+v", mode, doc)
		}
		if mode == "mono" && doc.Render != "" {
			t.Errorf("mono: unexpected shape-rendering %q", doc.Render)
		}
		if mode != "mono" && doc.Render != "crispEdges" {
			t.Errorf("%s: shape-rendering = %q, want crispEdges", mode, doc.Render)
		}
		for _, forbidden := range []string{"<script", "<?xml", "<!--", "exif", "xmp", "gps", "<image", "href", "onload"} {
			if strings.Contains(strings.ToLower(text), forbidden) {
				t.Errorf("%s: SVG contains %q", mode, forbidden)
			}
		}
		decoder := xml.NewDecoder(bytes.NewReader(out.Data))
		for {
			token, err := decoder.Token()
			if errors.Is(err, io.EOF) {
				break
			}
			if err != nil {
				t.Fatalf("%s: invalid XML: %v", mode, err)
			}
			if start, ok := token.(xml.StartElement); ok && start.Name.Local != "svg" && start.Name.Local != "path" {
				t.Errorf("%s: unexpected SVG element %q", mode, start.Name.Local)
			}
		}
		if mode == "color" && !strings.Contains(text, "fill-opacity=") {
			t.Errorf("color: semi-transparent region lost its alpha: %s", text)
		}
		if mode == "mono" && strings.Contains(text, "fill-opacity=") {
			t.Errorf("mono: output was not flattened: %s", text)
		}
	}
}

func TestVectorUsesProcessedFirstFrame(t *testing.T) {
	p := parse(t, `{"version":1,"steps":[
		{"op":"rotate","params":{"angle":90}},
		{"op":"convert","params":{"format":"svg"}}
	]}`)
	out, err := Process(animatedGIF(t), p, ProcessLimits{})
	if err != nil {
		t.Fatal(err)
	}
	if out.Pages != 1 || out.Width != 30 || out.Height != 40 {
		t.Fatalf("output = %+v, want one 30x40 frame", out)
	}
	text := string(out.Data)
	if !strings.Contains(text, `width="30" height="40"`) || !strings.Contains(text, "#FF0000") {
		t.Errorf("SVG does not contain the rotated red first frame: %s", text)
	}
	for _, other := range []string{"#00FF00", "#0000FF"} {
		if strings.Contains(text, other) {
			t.Errorf("SVG contains later animation frame color %s", other)
		}
	}
}

func TestNativeVectorErrorsSkipRasterClassification(t *testing.T) {
	native := &nativeVectorError{fmt.Errorf("%w: forced test failure", ErrEncode)}
	if needsEncodeFailureClassification(native, "png") {
		t.Error("native VTracer error entered raster encode failure classification")
	}
	if !errors.Is(native, ErrEncode) {
		t.Error("native marker must preserve the public encode error")
	}
	if !needsEncodeFailureClassification(fmt.Errorf("%w: raster", ErrEncode), "png") {
		t.Error("raster encode error must retain decode/memory classification")
	}
	if needsEncodeFailureClassification(fmt.Errorf("%w: raster", ErrEncode), "bmp") {
		t.Error("Go BMP encoder must not be reclassified through libvips")
	}
}

func TestVectorLimits(t *testing.T) {
	p := parse(t, vectorPipeline("color"))
	if _, err := Process(vectorInput(t, 32, 24), p, ProcessLimits{MaxOutputBytes: 1}); !errors.Is(err, ErrOutputTooLarge) {
		t.Errorf("small output limit: err = %v, want ErrOutputTooLarge", err)
	}
	// 2001x2000 is just over the hard cap. Resizing to it also checks the
	// limit after all earlier pipeline operations have run.
	in := vectorInput(t, 32, 24)
	large := parse(t, `{"version":1,"steps":[
		{"op":"resize","params":{"width":2001,"height":2000,"mode":"fill","enlarge":true}},
		{"op":"convert","params":{"format":"svg"}}
	]}`)
	if _, err := Process(in, large, ProcessLimits{}); !errors.Is(err, ErrTooManyPixels) {
		t.Errorf("pixel limit: err = %v, want ErrTooManyPixels", err)
	}
}

func TestVectorRejectsSVGUpload(t *testing.T) {
	_, err := Process([]byte(`<svg xmlns="http://www.w3.org/2000/svg"/>`), parse(t, vectorPipeline("color")), ProcessLimits{})
	if !errors.Is(err, ErrUnsupported) {
		t.Errorf("err = %v, want ErrUnsupported", err)
	}
}
