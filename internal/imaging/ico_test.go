//go:build vips

package imaging

import (
	"bytes"
	"encoding/binary"
	"image/color"
	"image/png"
	"testing"
)

type icoEntry struct {
	size   int
	offset int
	length int
}

func parseICO(t *testing.T, data []byte) []icoEntry {
	t.Helper()
	if len(data) < 6 {
		t.Fatal("ICO too short")
	}
	if res := binary.LittleEndian.Uint16(data[0:]); res != 0 {
		t.Errorf("reserved = %d, want 0", res)
	}
	if typ := binary.LittleEndian.Uint16(data[2:]); typ != 1 {
		t.Errorf("type = %d, want 1", typ)
	}
	n := int(binary.LittleEndian.Uint16(data[4:]))
	if len(data) < 6+16*n {
		t.Fatal("ICO directory truncated")
	}
	entries := make([]icoEntry, n)
	for i := range n {
		rec := data[6+16*i : 6+16*(i+1)]
		w, h := int(rec[0]), int(rec[1])
		if w == 0 {
			w = 256
		}
		if h == 0 {
			h = 256
		}
		if w != h {
			t.Errorf("entry %d is %dx%d, want square", i, w, h)
		}
		if planes := binary.LittleEndian.Uint16(rec[4:]); planes != 1 {
			t.Errorf("entry %d planes = %d, want 1", i, planes)
		}
		if bpp := binary.LittleEndian.Uint16(rec[6:]); bpp != 32 {
			t.Errorf("entry %d bpp = %d, want 32", i, bpp)
		}
		length := int(binary.LittleEndian.Uint32(rec[8:]))
		offset := int(binary.LittleEndian.Uint32(rec[12:]))
		if offset < 6+16*n || offset+length > len(data) {
			t.Errorf("entry %d range %d+%d outside %d bytes", i, offset, length, len(data))
		}
		entries[i] = icoEntry{size: w, offset: offset, length: length}
	}
	return entries
}

func TestEncodeICO(t *testing.T) {
	src := solidNRGBA(t, 300, 200, color.NRGBA{R: 200, G: 80, B: 60, A: 255})
	// Make one corner transparent to check alpha survives.
	src.SetNRGBA(0, 0, color.NRGBA{})
	data, err := encodeICO(src)
	if err != nil {
		t.Fatal(err)
	}
	entries := parseICO(t, data)
	wantSizes := []int{16, 32, 48, 64, 128, 256}
	if len(entries) != len(wantSizes) {
		t.Fatalf("%d entries, want %d", len(entries), len(wantSizes))
	}
	for i, want := range wantSizes {
		e := entries[i]
		if e.size != want {
			t.Errorf("entry %d size = %d, want %d", i, e.size, want)
		}
		payload := data[e.offset : e.offset+e.length]
		if !bytes.HasPrefix(payload, []byte("\x89PNG\r\n\x1a\n")) {
			t.Errorf("entry %d is not a PNG", i)
		}
		img, err := png.Decode(bytes.NewReader(payload))
		if err != nil {
			t.Errorf("entry %d: %v", i, err)
			continue
		}
		if b := img.Bounds(); b.Dx() != want || b.Dy() != want {
			t.Errorf("entry %d PNG is %dx%d, want %dx%d", i, b.Dx(), b.Dy(), want, want)
		}
		// A 300x200 source is letterboxed in a square: the top-left corner
		// is transparent padding, the center has the source color.
		if _, _, _, a := img.At(0, 0).RGBA(); a != 0 {
			t.Errorf("entry %d corner alpha = %d, want 0", i, a)
		}
		r, g, b, a := img.At(want/2, want/2).RGBA()
		if a == 0 || r>>8 < 180 || g>>8 < 60 || b>>8 < 40 {
			t.Errorf("entry %d center = %d,%d,%d,%d", i, r>>8, g>>8, b>>8, a>>8)
		}
	}
}

func TestEncodeICODoesNotEnlargeTinySource(t *testing.T) {
	for _, tc := range []struct {
		width, height int
		want          int
	}{
		{1, 1, 1},
		{8, 16, 16},
		{15, 15, 15},
		{16, 8, 16},
	} {
		src := solidNRGBA(t, tc.width, tc.height, color.NRGBA{R: 40, G: 120, B: 200, A: 255})
		data, err := encodeICO(src)
		if err != nil {
			t.Fatal(err)
		}
		entries := parseICO(t, data)
		if len(entries) != 1 || entries[0].size != tc.want {
			t.Errorf("%dx%d: entries = %+v, want one %dpx icon", tc.width, tc.height, entries, tc.want)
			continue
		}
		e := entries[0]
		img, err := png.Decode(bytes.NewReader(data[e.offset : e.offset+e.length]))
		if err != nil {
			t.Fatal(err)
		}
		if img.Bounds().Dx() != tc.want || img.Bounds().Dy() != tc.want {
			t.Errorf("%dx%d: PNG bounds = %v, want %dx%d", tc.width, tc.height, img.Bounds(), tc.want, tc.want)
		}
	}
}

func TestProcessICOOutput(t *testing.T) {
	in := solidPNG(t, 64, 48, color.NRGBA{R: 40, G: 120, B: 200, A: 255})
	cases := []struct {
		name     string
		resize   string
		wantLast int
		wantN    int
	}{
		{"automatic", "", 64, 4},
		{"selected smaller size", `{"op":"resize","params":{"longestEdge":32,"mode":"fit","enlarge":true}},`, 32, 2},
		{"selected size enlarges", `{"op":"resize","params":{"longestEdge":256,"mode":"fit","enlarge":true}},`, 256, 6},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			doc := `{"version":1,"steps":[` + tc.resize + `{"op":"convert","params":{"format":"ico"}}]}`
			out, err := Process(in, parse(t, doc), ProcessLimits{})
			if err != nil {
				t.Fatal(err)
			}
			if out.Format != "ico" {
				t.Fatalf("format = %q, want ico", out.Format)
			}
			entries := parseICO(t, out.Data)
			if len(entries) != tc.wantN || entries[len(entries)-1].size != tc.wantLast {
				t.Errorf("entries = %+v, want %d entries ending at %d", entries, tc.wantN, tc.wantLast)
			}
		})
	}
}
