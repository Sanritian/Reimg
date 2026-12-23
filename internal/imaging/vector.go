//go:build vips

package imaging

/*
#cgo LDFLAGS: -L${SRCDIR}/../../native/vtracer/target/release -lreimg_vtracer -lgcc_s -lutil -lrt -lpthread -lm -ldl
#include <stddef.h>
#include <stdint.h>
#include <stdlib.h>

int reimg_vtracer_trace(const uint8_t *pixels, size_t width, size_t height,
	const char *mode, size_t max_output_bytes, uint8_t **output, size_t *length);
void reimg_vtracer_free(uint8_t *ptr, size_t length);
*/
import "C"

import (
	"fmt"
	"unsafe"

	"github.com/benerages/pixsheaf/internal/pipeline"
)

const (
	vectorOK              = 0
	vectorInvalidArgument = 1
	vectorTooManyPixels   = 2
	vectorInvalidMode     = 3
	vectorTraceFailed     = 4
	vectorOutputTooLarge  = 5
	vectorPanic           = 6
)

// encodeVector traces the processed first frame. The pixel limit is checked
// before toNRGBA allocates its buffer; the native ABI checks it again.
func encodeVector(im *image, conv pipeline.Convert, lim ProcessLimits) ([]byte, error) {
	size := im.size()
	if size.Pixels() > MaxVectorPixels {
		return nil, fmt.Errorf("%w: vectorization is limited to %d pixels, got %dx%d", ErrTooManyPixels, MaxVectorPixels, size.Width, size.Height)
	}
	limit := int64(MaxVectorOutputBytes)
	if lim.MaxOutputBytes > 0 && lim.MaxOutputBytes < limit {
		limit = lim.MaxOutputBytes
	}
	if limit < 1 {
		return nil, fmt.Errorf("%w: invalid output byte limit %d", ErrOutputTooLarge, lim.MaxOutputBytes)
	}
	img, free, err := toNRGBA(im)
	if err != nil {
		return nil, err
	}
	defer free()
	mode := C.CString(conv.VectorMode)
	defer C.free(unsafe.Pointer(mode))
	var out *C.uint8_t
	var n C.size_t
	rc := C.reimg_vtracer_trace(
		(*C.uint8_t)(unsafe.Pointer(&img.Pix[0])), C.size_t(size.Width), C.size_t(size.Height),
		mode, C.size_t(limit), &out, &n,
	)
	if rc != vectorOK {
		if out != nil {
			C.reimg_vtracer_free(out, n)
		}
		switch rc {
		case vectorTooManyPixels:
			return nil, fmt.Errorf("%w: vectorization is limited to %d pixels", ErrTooManyPixels, MaxVectorPixels)
		case vectorOutputTooLarge:
			return nil, fmt.Errorf("%w: SVG exceeds %d bytes or its path complexity limit", ErrOutputTooLarge, limit)
		case vectorInvalidArgument, vectorInvalidMode:
			return nil, fmt.Errorf("%w: invalid vectorization argument (code %d)", ErrInvalidInput, int(rc))
		case vectorTraceFailed:
			return nil, &nativeVectorError{fmt.Errorf("%w: VTracer could not trace the image", ErrEncode)}
		case vectorPanic:
			return nil, &nativeVectorError{fmt.Errorf("%w: VTracer panicked", ErrEncode)}
		default:
			return nil, &nativeVectorError{fmt.Errorf("%w: unknown VTracer error code %d", ErrEncode, int(rc))}
		}
	}
	defer C.reimg_vtracer_free(out, n)
	if n == 0 || uint64(n) > uint64(limit) || uint64(n) > uint64(^uint(0)>>1) {
		return nil, fmt.Errorf("%w: invalid SVG buffer length %d", ErrOutputTooLarge, uint64(n))
	}
	return C.GoBytes(unsafe.Pointer(out), C.int(n)), nil
}
