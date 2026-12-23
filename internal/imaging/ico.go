//go:build vips

package imaging

import (
	"bytes"
	"encoding/binary"
	"fmt"
	goimage "image"
	"image/png"
	"math"

	xdraw "golang.org/x/image/draw"
)

// icoSizes are the standard square icon sizes written into an ICO file. Only
// sizes up to the source's longest edge are included, so automatic mode never
// enlarges a small source. A source smaller than 16 px gets one entry at its
// actual longest edge instead.
var icoSizes = []int{16, 32, 48, 64, 128, 256}

func icoSizesFor(width, height int) []int {
	longest := max(width, height)
	sizes := make([]int, 0, len(icoSizes))
	for _, size := range icoSizes {
		if size <= longest {
			sizes = append(sizes, size)
		}
	}
	if len(sizes) == 0 {
		return []int{longest}
	}
	return sizes
}

// encodeICO writes a multi-size ICO whose entries are PNG images (supported
// by Windows Vista and later, browsers, and common icon tools). The source
// keeps its aspect ratio and is centered on a transparent square canvas.
func encodeICO(src *goimage.NRGBA) ([]byte, error) {
	b := src.Bounds()
	sizes := icoSizesFor(b.Dx(), b.Dy())
	entries := make([][]byte, len(sizes))
	for i, size := range sizes {
		dst := goimage.NewNRGBA(goimage.Rect(0, 0, size, size))
		scale := math.Min(float64(size)/float64(b.Dx()), float64(size)/float64(b.Dy()))
		w := max(1, int(math.Round(float64(b.Dx())*scale)))
		h := max(1, int(math.Round(float64(b.Dy())*scale)))
		x, y := (size-w)/2, (size-h)/2
		xdraw.CatmullRom.Scale(dst, goimage.Rect(x, y, x+w, y+h), src, b, xdraw.Over, nil)
		var buf bytes.Buffer
		if err := png.Encode(&buf, dst); err != nil {
			return nil, fmt.Errorf("%w: %v", ErrEncode, err)
		}
		entries[i] = buf.Bytes()
	}
	return buildICO(sizes, entries), nil
}

// buildICO lays out the ICONDIR, the ICONDIRENTRY table, and the PNG data.
func buildICO(sizes []int, entries [][]byte) []byte {
	total := 6 + 16*len(sizes)
	for _, e := range entries {
		total += len(e)
	}
	out := make([]byte, 0, total)
	out = binary.LittleEndian.AppendUint16(out, 0) // reserved
	out = binary.LittleEndian.AppendUint16(out, 1) // type: icon
	out = binary.LittleEndian.AppendUint16(out, uint16(len(sizes)))
	offset := 6 + 16*len(sizes)
	for i, size := range sizes {
		dim := byte(size)
		if size >= 256 {
			dim = 0 // 0 means 256 in an ICO directory entry
		}
		out = append(out, dim, dim, 0, 0)
		out = binary.LittleEndian.AppendUint16(out, 1)  // color planes
		out = binary.LittleEndian.AppendUint16(out, 32) // bits per pixel
		out = binary.LittleEndian.AppendUint32(out, uint32(len(entries[i])))
		out = binary.LittleEndian.AppendUint32(out, uint32(offset))
		offset += len(entries[i])
	}
	for _, e := range entries {
		out = append(out, e...)
	}
	return out
}
