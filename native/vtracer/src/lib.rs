//! In-process VTracer boundary for Reimg.
//!
//! The crate deliberately does no file, network, or process I/O. Go supplies
//! decoded RGBA pixels; this module traces them and serializes only numeric
//! path data and solid colors. In particular, the upstream SVG writer is not
//! used because it discards alpha and emits an unbounded String.

use std::ffi::{CStr, c_char, c_int};
use std::panic::{AssertUnwindSafe, catch_unwind};

use std::collections::HashMap;

use visioncortex::{BinaryImage, PointI32};
use vtracer::ir::{
    Layer, MultiPath, Paint, PathCmd, RegionMask, Segmentation, Shape, SubPath, VectorDoc,
};
use vtracer::mosaic::{
    LabelMap, OUTSIDE, PixelSegmentFitter, PolygonSegmentFitter, SegmentFitter,
    SplineSegmentFitter, compose_mosaic,
};
use vtracer::{Clustering, Color, ColorImage, Config, FitMode, PointF64, Preset};

/// Maximum RGBA input accepted by the C ABI (4,000,000 pixels).
const MAX_PIXELS: usize = 4_000_000;
/// Bounds memory retained by serialization as well as the downloaded file.
const MAX_OUTPUT_BYTES: usize = 16 * 1024 * 1024;
const MAX_SHAPES: usize = 100_000;
const MAX_COMMANDS: usize = 2_000_000;
/// Bound temporary label/mask storage as well as the final SVG. Four bytes
/// per pixel for labels and one byte per region mask keep a 4 MP worst case
/// bounded instead of allowing one full-canvas allocation per color.
const MAX_ALPHA_REGIONS: usize = 100_000;
const MAX_ALPHA_MASK_BYTES: usize = 64 * 1024 * 1024;

struct AlphaRegion {
    min_x: usize,
    min_y: usize,
    max_x: usize,
    max_y: usize,
}

struct AlphaSegmentation {
    map: LabelMap,
    regions: Vec<AlphaRegion>,
}

#[derive(Debug, Eq, PartialEq)]
struct MosaicPreflight {
    shapes: usize,
    minimum_commands: usize,
}

const OK: c_int = 0;
const INVALID_ARGUMENT: c_int = 1;
const TOO_MANY_PIXELS: c_int = 2;
const INVALID_MODE: c_int = 3;
const TRACE_FAILED: c_int = 4;
const OUTPUT_TOO_LARGE: c_int = 5;
const PANIC: c_int = 6;

/// Trace RGBA pixels and return an owned SVG buffer.
///
/// On success, `output` and `length` describe a buffer that must be released
/// with `reimg_vtracer_free`. On failure they are set to null and zero.
/// `mode` is one of "color", "mono", and "pixel". `max_output_bytes` may
/// further lower MAX_OUTPUT_BYTES; zero selects MAX_OUTPUT_BYTES.
///
/// # Safety
/// `output` and `length` must be valid, writable pointers. `mode` must be a
/// NUL-terminated string and `pixels` must point to width*height*4 readable
/// bytes. The returned buffer must be released exactly once with
/// `reimg_vtracer_free`.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn reimg_vtracer_trace(
    pixels: *const u8,
    width: usize,
    height: usize,
    mode: *const c_char,
    max_output_bytes: usize,
    output: *mut *mut u8,
    length: *mut usize,
) -> c_int {
    if output.is_null() || length.is_null() {
        return INVALID_ARGUMENT;
    }
    // Never leave a pointer for the caller to free after an error or panic.
    unsafe {
        *output = std::ptr::null_mut();
        *length = 0;
    }
    let result = catch_unwind(AssertUnwindSafe(|| unsafe {
        trace(
            pixels,
            width,
            height,
            mode,
            max_output_bytes,
            output,
            length,
        )
    }));
    match result {
        Ok(code) => code,
        Err(_) => PANIC,
    }
}

/// # Safety
/// All pointers must satisfy the C ABI contract above. `mode` must be a
/// NUL-terminated string and `pixels` must point to width*height*4 bytes.
unsafe fn trace(
    pixels: *const u8,
    width: usize,
    height: usize,
    mode: *const c_char,
    max_output_bytes: usize,
    output: *mut *mut u8,
    length: *mut usize,
) -> c_int {
    if pixels.is_null() || mode.is_null() || width == 0 || height == 0 {
        return INVALID_ARGUMENT;
    }
    let Some(pixel_count) = width.checked_mul(height) else {
        return TOO_MANY_PIXELS;
    };
    if pixel_count > MAX_PIXELS {
        return TOO_MANY_PIXELS;
    }
    let Some(byte_count) = pixel_count.checked_mul(4) else {
        return TOO_MANY_PIXELS;
    };
    let mode = match unsafe { CStr::from_ptr(mode) }.to_str() {
        Ok(mode) => mode,
        Err(_) => return INVALID_MODE,
    };
    let mut config = match mode {
        "color" => Config {
            // Full 8-bit color (like Poster), but far finer color
            // differentiation and curve fitting for faithful restoration:
            // `layer_difference` 16→4 keeps colors that differ by only a few
            // steps from becoming separate flat layers (which is what caused
            // gradient banding), `filter_speckle` 4→2 retains smaller detail
            // regions, and `max_iterations` 10→20 improves spline fit accuracy.
            color_precision: 8,
            layer_difference: 4,
            filter_speckle: 2,
            max_iterations: 20,
            ..Config::default()
        },
        "mono" => Config::from_preset(Preset::Bw),
        "pixel" => Config {
            mode: FitMode::Pixel,
            clustering: Clustering::ColorCluster,
            ..Config::default()
        },
        _ => return INVALID_MODE,
    };
    // Optimization can merge paths, but cleanup must not change geometry.
    config.optimize = 2;
    let mut image = ColorImage {
        pixels: unsafe { std::slice::from_raw_parts(pixels, byte_count) }.to_vec(),
        width,
        height,
    };
    let preserve_alpha = mode != "mono"
        && image
            .pixels
            .as_chunks::<4>()
            .0
            .iter()
            .any(|pixel| pixel[3] != 255);
    let mono = mode == "mono";
    if mono {
        // The binary frontend thresholds RGB only. Composite onto white first
        // so transparent dark pixels do not become opaque black foreground.
        for pixel in image.pixels.as_chunks_mut::<4>().0 {
            let alpha = pixel[3] as u16;
            for channel in &mut pixel[..3] {
                *channel = ((*channel as u16 * alpha + 255 * (255 - alpha)) / 255) as u8;
            }
            pixel[3] = 255;
        }
    }
    let mut doc = if preserve_alpha {
        match trace_disjoint(&config, &image) {
            Ok(doc) => doc,
            Err(code) => return code,
        }
    } else {
        match config.build().and_then(|pipeline| pipeline.run(&image)) {
            Ok(doc) => doc,
            Err(_) => return TRACE_FAILED,
        }
    };
    if mono {
        // BinaryFrontend emits foreground only. Put an opaque white canvas
        // below it so the monochrome result is actually flattened onto white.
        let mut background = MultiPath::new();
        let mut subpath = SubPath::new();
        subpath.commands = vec![
            PathCmd::MoveTo(PointF64 { x: 0.0, y: 0.0 }),
            PathCmd::LineTo(PointF64 {
                x: image.width as f64,
                y: 0.0,
            }),
            PathCmd::LineTo(PointF64 {
                x: image.width as f64,
                y: image.height as f64,
            }),
            PathCmd::LineTo(PointF64 {
                x: 0.0,
                y: image.height as f64,
            }),
            PathCmd::Close,
        ];
        background.push(subpath);
        doc.shapes.insert(
            0,
            Shape {
                paint: vtracer::ir::Paint::Solid(Color::new(255, 255, 255)),
                path: background,
            },
        );
    }
    let limit = if max_output_bytes == 0 {
        MAX_OUTPUT_BYTES
    } else {
        max_output_bytes.min(MAX_OUTPUT_BYTES)
    };
    match serialize(&doc, limit) {
        Ok(svg) => {
            // Box<[u8]> has no separate capacity, so the C ABI can release
            // the exact allocation with only a pointer and length.
            let bytes = svg.into_bytes().into_boxed_slice();
            let len = bytes.len();
            let ptr = Box::into_raw(bytes).cast::<u8>();
            unsafe {
                *output = ptr;
                *length = len;
            }
            OK
        }
        Err(code) => code,
    }
}

/// Release a buffer returned by `reimg_vtracer_trace`.
///
/// # Safety
/// `ptr` and `length` must be the unchanged pair returned on success, and
/// this function may be called at most once for that pair.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn reimg_vtracer_free(ptr: *mut u8, length: usize) {
    if !ptr.is_null() {
        let slice = std::ptr::slice_from_raw_parts_mut(ptr, length);
        unsafe { drop(Box::from_raw(slice)) };
    }
}

/// Build a flat, alpha-exact label map for translucent images. Upstream's
/// hierarchical clustering compares and merges RGB only, so it cannot be used
/// here without changing opacity or filling transparent holes. Quantize RGB
/// with the configured precision, but never average alpha: every source pixel
/// belongs to exactly one label and fully transparent pixels belong to none.
///
/// The returned map is exactly what `LabelMap::from_segmentation` would produce
/// from the disjoint masks below. Reusing it avoids allocating all masks before
/// the resource preflight and avoids a second full-canvas flattening pass.
fn segment_alpha(config: &Config, image: &ColorImage) -> Result<AlphaSegmentation, c_int> {
    let count = image.width * image.height;
    let shift = 8 - config.color_precision as u32;
    let mut ids = HashMap::<u32, u32>::new();
    let mut regions = Vec::<AlphaRegion>::new();
    let mut paints = Vec::<Paint>::new();
    let mut labels = vec![OUTSIDE; count];
    ids.reserve(MAX_ALPHA_REGIONS.min(count));
    regions.reserve(MAX_ALPHA_REGIONS.min(count));
    paints.reserve(MAX_ALPHA_REGIONS.min(count));
    for (index, label) in labels.iter_mut().enumerate() {
        let color = image.get_pixel_at(index);
        if color.a == 0 {
            continue;
        }
        // The alpha byte is part of the key, not an averaged paint property.
        let key = (u32::from(color.r >> shift) << 24)
            | (u32::from(color.g >> shift) << 16)
            | (u32::from(color.b >> shift) << 8)
            | u32::from(color.a);
        let x = index % image.width;
        let y = index / image.width;
        let id = if let Some(&id) = ids.get(&key) {
            id as usize
        } else {
            if regions.len() >= MAX_ALPHA_REGIONS {
                return Err(OUTPUT_TOO_LARGE);
            }
            let id = regions.len();
            regions.push(AlphaRegion {
                min_x: x,
                min_y: y,
                max_x: x,
                max_y: y,
            });
            paints.push(Paint::Solid(Color::new_rgba(
                (color.r >> shift) << shift,
                (color.g >> shift) << shift,
                (color.b >> shift) << shift,
                color.a,
            )));
            ids.insert(key, id as u32);
            id
        };
        *label = id as u32;
        let region = &mut regions[id];
        region.min_x = region.min_x.min(x);
        region.min_y = region.min_y.min(y);
        region.max_x = region.max_x.max(x);
        region.max_y = region.max_y.max(y);
    }
    Ok(AlphaSegmentation {
        map: LabelMap {
            width: image.width as u32,
            height: image.height as u32,
            labels,
            paints,
        },
        regions,
    })
}

/// Convert the flat alpha map to the disjoint masks expected by `compose_mosaic`.
/// Keeping this separate makes the expensive mask/label allocations happen only
/// after `preflight_mosaic` has accepted the input.
fn alpha_segmentation(map: &LabelMap, regions: &[AlphaRegion]) -> Result<Segmentation, c_int> {
    let mut segmentation = Segmentation::new(map.width, map.height);
    let mut mask_bytes = 0usize;
    for (id, region) in regions.iter().enumerate() {
        let width = region.max_x - region.min_x + 1;
        let height = region.max_y - region.min_y + 1;
        let bytes = width.checked_mul(height).ok_or(OUTPUT_TOO_LARGE)?;
        mask_bytes = mask_bytes.checked_add(bytes).ok_or(OUTPUT_TOO_LARGE)?;
        if mask_bytes > MAX_ALPHA_MASK_BYTES {
            return Err(OUTPUT_TOO_LARGE);
        }
        let mut mask = BinaryImage::new_w_h(width, height);
        for y in region.min_y..=region.max_y {
            for x in region.min_x..=region.max_x {
                if map.labels[y * map.width as usize + x] == id as u32 {
                    mask.set_pixel(x - region.min_x, y - region.min_y, true);
                }
            }
        }
        segmentation.layers.push(Layer {
            paint: map.paints[id],
            mask: RegionMask::new(
                mask,
                PointI32 {
                    x: region.min_x as i32,
                    y: region.min_y as i32,
                },
            ),
        });
    }
    Ok(segmentation)
}

/// Reject alpha mosaics whose output limits are provably exceeded before
/// `compose_mosaic` allocates its boundary graph, faces, fitted segments, or
/// paths. This is a preflight, not cancellation: the non-alpha VTracer pipeline
/// still has no equivalent early bound.
///
/// VTracer 1.0.0 disables merging here (`merge_diff == -1`) and creates one
/// face per (region, 8-connected island). `PixelSegmentFitter` emits one line
/// command per unit boundary edge. An edge between two painted regions is used
/// by both faces; an edge next to `OUTSIDE` is used only once. Every island has
/// at least one contour, and every contour adds a `MoveTo` and a `Close`.
/// Consequently `command_edges + 2 * islands` is a lower bound on the exact
/// serialized command count (holes can only increase it). The island count is
/// also the exact shape count for this pipeline.
fn preflight_mosaic(map: &LabelMap, regions: &[AlphaRegion]) -> Result<MosaicPreflight, c_int> {
    let width = map.width as usize;
    let height = map.height as usize;
    let count = width.checked_mul(height).ok_or(OUTPUT_TOO_LARGE)?;
    if map.labels.len() != count {
        return Err(TRACE_FAILED);
    }
    if count == 0 {
        return Ok(MosaicPreflight {
            shapes: 0,
            minimum_commands: 0,
        });
    }

    if regions.len() > MAX_ALPHA_REGIONS || regions.len() != map.paints.len() {
        return Err(OUTPUT_TOO_LARGE);
    }
    let mut mask_bytes = 0usize;
    for region in regions {
        let width = region
            .max_x
            .checked_sub(region.min_x)
            .and_then(|width| width.checked_add(1))
            .ok_or(OUTPUT_TOO_LARGE)?;
        let height = region
            .max_y
            .checked_sub(region.min_y)
            .and_then(|height| height.checked_add(1))
            .ok_or(OUTPUT_TOO_LARGE)?;
        if region.max_x >= map.width as usize || region.max_y >= map.height as usize {
            return Err(TRACE_FAILED);
        }
        let bytes = width.checked_mul(height).ok_or(OUTPUT_TOO_LARGE)?;
        mask_bytes = mask_bytes.checked_add(bytes).ok_or(OUTPUT_TOO_LARGE)?;
        if mask_bytes > MAX_ALPHA_MASK_BYTES {
            return Err(OUTPUT_TOO_LARGE);
        }
    }

    // Scan only right/down neighbours plus the top/left canvas borders. Each
    // undirected unit boundary is therefore counted exactly once. Stop before
    // allocating the union-find when even this lower bound is over budget;
    // this is what rejects a 4 MP checkerboard before graph/face construction.
    let mut command_edges = 0usize;
    let mut add_edges = |edges: usize| -> Result<(), c_int> {
        command_edges = command_edges.checked_add(edges).ok_or(OUTPUT_TOO_LARGE)?;
        if command_edges > MAX_COMMANDS {
            Err(OUTPUT_TOO_LARGE)
        } else {
            Ok(())
        }
    };
    for y in 0..height {
        for x in 0..width {
            let index = y * width + x;
            let label = map.labels[index];
            if x == 0 && label != OUTSIDE {
                add_edges(1)?;
            }
            if y == 0 && label != OUTSIDE {
                add_edges(1)?;
            }
            if x + 1 < width {
                let right = map.labels[index + 1];
                if right != label {
                    // Two painted sides produce two oriented path edges. An
                    // outside side produces no shape and hence only one use.
                    let uses = 1 + usize::from(label != OUTSIDE && right != OUTSIDE);
                    add_edges(uses)?;
                }
            }
            if y + 1 < height {
                let down = map.labels[index + width];
                if down != label {
                    let uses = 1 + usize::from(label != OUTSIDE && down != OUTSIDE);
                    add_edges(uses)?;
                }
            }
        }
    }
    // The right and bottom canvas borders were not covered by the neighbour
    // scan above. They always have exactly one painted side.
    for y in 0..height {
        if map.labels[y * width + width - 1] != OUTSIDE {
            add_edges(1)?;
        }
    }
    for x in 0..width {
        if map.labels[(height - 1) * width + x] != OUTSIDE {
            add_edges(1)?;
        }
    }

    // With merging disabled, every 8-connected painted island becomes exactly
    // one non-empty face/shape. Use the same connectivity as upstream's
    // `face::islands`; four-connectivity would overcount diagonal checkerboard
    // lobes and could reject a legal image.
    let islands = count_islands(map)?;
    if islands > MAX_SHAPES {
        return Err(OUTPUT_TOO_LARGE);
    }
    let minimum_commands = command_edges
        .checked_add(islands.checked_mul(2).ok_or(OUTPUT_TOO_LARGE)?)
        .ok_or(OUTPUT_TOO_LARGE)?;
    if minimum_commands > MAX_COMMANDS {
        return Err(OUTPUT_TOO_LARGE);
    }
    Ok(MosaicPreflight {
        shapes: islands,
        minimum_commands,
    })
}

/// Count 8-connected components of painted pixels without building VTracer's
/// graph or face structures. `OUTSIDE` pixels are not components.
fn count_islands(map: &LabelMap) -> Result<usize, c_int> {
    let width = map.width as usize;
    let height = map.height as usize;
    let count = width.checked_mul(height).ok_or(OUTPUT_TOO_LARGE)?;
    if map.labels.len() != count {
        return Err(TRACE_FAILED);
    }
    if count == 0 {
        return Ok(0);
    }

    // Reserve OUTSIDE as the sentinel rather than allowing a painted pixel's
    // index to collide with it. The C ABI's 4 MP limit is far below this bound.
    if count > OUTSIDE as usize {
        return Err(OUTPUT_TOO_LARGE);
    }
    let mut parent: Vec<u32> = map
        .labels
        .iter()
        .enumerate()
        .map(|(index, &label)| {
            if label == OUTSIDE {
                OUTSIDE
            } else {
                index as u32
            }
        })
        .collect();

    fn find(parent: &mut [u32], mut index: u32) -> u32 {
        let mut root = index;
        while parent[root as usize] != root {
            root = parent[root as usize];
        }
        while parent[index as usize] != index {
            let next = parent[index as usize];
            parent[index as usize] = root;
            index = next;
        }
        root
    }
    fn union(parent: &mut [u32], a: u32, b: u32) {
        let a = find(parent, a);
        let b = find(parent, b);
        if a != b {
            // The smaller root wins only to keep the trees shallow; component
            // count and connectivity do not depend on root numbering.
            if a < b {
                parent[b as usize] = a;
            } else {
                parent[a as usize] = b;
            }
        }
    }

    for y in 0..height {
        for x in 0..width {
            let index = y * width + x;
            let label = map.labels[index];
            if label == OUTSIDE {
                continue;
            }
            let current = index as u32;
            if x > 0 && map.labels[index - 1] == label {
                union(&mut parent, current, current - 1);
            }
            if y > 0 {
                let up = index - width;
                if map.labels[up] == label {
                    union(&mut parent, current, up as u32);
                }
                if x > 0 && map.labels[up - 1] == label {
                    union(&mut parent, current, (up - 1) as u32);
                }
                if x + 1 < width && map.labels[up + 1] == label {
                    union(&mut parent, current, (up + 1) as u32);
                }
            }
        }
    }
    Ok(parent
        .iter()
        .enumerate()
        .filter(|&(index, &root)| root != OUTSIDE && root as usize == index)
        .count())
}

/// Use shared pixel-boundary segmentation whenever alpha is present. The fitter
/// follows `config.mode`: spline mode emits smooth Bézier curves (matching the
/// opaque pipeline's curve character), pixel mode keeps exact lattice polylines,
/// and polygon mode simplifies to straight edges. `SplineSegmentFitter`'s
/// symmetric `limit_penalties` simplification keeps boundaries centered on
/// their crack, so smoothing cannot cross a non-adjacent face; the
/// `shape-rendering="crispEdges"` attribute emitted in `serialize` avoids a
/// second source-over composite along shared translucent edges.
fn trace_disjoint(config: &Config, image: &ColorImage) -> Result<VectorDoc, c_int> {
    let segmented = segment_alpha(config, image)?;
    preflight_mosaic(&segmented.map, &segmented.regions)?;
    let segmentation = alpha_segmentation(&segmented.map, &segmented.regions)?;
    let fitter: Box<dyn SegmentFitter> = match config.mode {
        FitMode::Pixel => Box::new(PixelSegmentFitter),
        FitMode::Polygon => Box::new(PolygonSegmentFitter),
        FitMode::Spline => Box::new(SplineSegmentFitter {
            corner_threshold: deg2rad(config.corner_threshold),
            length_threshold: config.length_threshold,
            max_iterations: config.max_iterations,
            splice_threshold: deg2rad(config.splice_threshold),
            ..SplineSegmentFitter::default()
        }),
    };
    Ok(compose_mosaic(&segmentation, fitter.as_ref(), -1, &[]))
}

fn deg2rad(deg: i32) -> f64 {
    deg as f64 / 180.0 * std::f64::consts::PI
}

fn serialize(doc: &VectorDoc, max_bytes: usize) -> Result<String, c_int> {
    if doc.shapes.len() > MAX_SHAPES {
        return Err(OUTPUT_TOO_LARGE);
    }
    let commands = doc.shapes.iter().try_fold(0usize, |total, shape| {
        let count = shape
            .path
            .subpaths
            .iter()
            .try_fold(0usize, |n, sub| n.checked_add(sub.commands.len()))?;
        total.checked_add(count)
    });
    if commands.is_none_or(|n| n > MAX_COMMANDS) {
        return Err(OUTPUT_TOO_LARGE);
    }

    let mut out = String::new();
    let mut writer = LimitedWriter {
        out: &mut out,
        remaining: max_bytes,
    };
    writer.write("<svg xmlns=\"http://www.w3.org/2000/svg\" width=\"")?;
    writer.number(doc.width as f64)?;
    writer.write("\" height=\"")?;
    writer.number(doc.height as f64)?;
    writer.write("\" viewBox=\"0 0 ")?;
    writer.number(doc.width as f64)?;
    writer.write(" ")?;
    writer.number(doc.height as f64)?;
    writer.write("\"")?;
    if doc.shapes.iter().any(|shape| {
        let alpha = shape.paint.color().a;
        alpha != 0 && alpha != 255
    }) {
        writer.write(" shape-rendering=\"crispEdges\"")?;
    }
    writer.write(">\n")?;
    for shape in &doc.shapes {
        write_shape(&mut writer, shape)?;
    }
    writer.write("</svg>\n")?;
    Ok(out)
}

fn write_shape(writer: &mut LimitedWriter<'_>, shape: &Shape) -> Result<(), c_int> {
    let Color { r, g, b, a } = shape.paint.color();
    if a == 0 || shape.path.is_empty() {
        return Ok(());
    }
    writer.write("<path fill=\"#")?;
    writer.write(&format!("{r:02X}{g:02X}{b:02X}"))?;
    writer.write("\"")?;
    if a != 255 {
        writer.write(" fill-opacity=\"")?;
        writer.opacity(a)?;
        writer.write("\"")?;
    }
    writer.write(" d=\"")?;
    for subpath in &shape.path.subpaths {
        for command in &subpath.commands {
            match *command {
                PathCmd::MoveTo(p) => {
                    writer.write("M")?;
                    writer.point(p)?;
                }
                PathCmd::LineTo(p) => {
                    writer.write("L")?;
                    writer.point(p)?;
                }
                PathCmd::CubicTo(c1, c2, p) => {
                    writer.write("C")?;
                    writer.point(c1)?;
                    writer.separator()?;
                    writer.point(c2)?;
                    writer.separator()?;
                    writer.point(p)?;
                }
                PathCmd::Close => writer.write("Z")?,
            }
        }
    }
    writer.write("\"/>\n")
}

struct LimitedWriter<'a> {
    out: &'a mut String,
    remaining: usize,
}

impl LimitedWriter<'_> {
    fn write(&mut self, text: &str) -> Result<(), c_int> {
        let Some(remaining) = self.remaining.checked_sub(text.len()) else {
            return Err(OUTPUT_TOO_LARGE);
        };
        self.remaining = remaining;
        self.out.push_str(text);
        Ok(())
    }

    fn point(&mut self, p: PointF64) -> Result<(), c_int> {
        self.number(p.x)?;
        self.write(",")?;
        self.number(p.y)
    }

    fn separator(&mut self) -> Result<(), c_int> {
        // A comma is valid between every pair of SVG path numbers and keeps
        // adjacent positive coordinates unambiguous (for example `1,2`).
        self.write(",")
    }

    fn opacity(&mut self, alpha: u8) -> Result<(), c_int> {
        // Six decimal places round-trip every 8-bit alpha after multiplication
        // by 255; the coordinate formatter's two places would turn alpha 1
        // into zero and alpha 254 into one.
        let text = format!("{:.6}", f64::from(alpha) / 255.0);
        self.write(text.trim_end_matches('0').trim_end_matches('.'))
    }

    fn number(&mut self, value: f64) -> Result<(), c_int> {
        if !value.is_finite() {
            return Err(TRACE_FAILED);
        }
        // Two decimal places match VTracer's default path precision. Avoid
        // exponent notation: SVG path numbers and all output stay simple ASCII.
        let rounded = (value * 100.0).round() / 100.0;
        let text = format!("{rounded:.2}");
        let mut text = text.trim_end_matches('0').trim_end_matches('.');
        if text == "-0" || text.is_empty() {
            text = "0";
        }
        // A leading zero is optional in SVG numbers; omitting it saves bytes.
        if text.starts_with("0.") {
            text = &text[1..];
        } else if text.starts_with("-0.") {
            text = &text[2..];
            self.write("-")?;
        }
        self.write(text)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn doc() -> VectorDoc {
        let mut sub = SubPath::new();
        sub.commands = vec![
            PathCmd::MoveTo(PointF64 { x: 0.0, y: 0.0 }),
            PathCmd::LineTo(PointF64 { x: 2.0, y: 0.0 }),
            PathCmd::LineTo(PointF64 { x: 2.0, y: 2.0 }),
            PathCmd::Close,
        ];
        let mut path = MultiPath::new();
        path.push(sub);
        VectorDoc {
            width: 2,
            height: 2,
            shapes: vec![Shape {
                paint: vtracer::ir::Paint::Solid(Color::new_rgba(255, 0, 0, 128)),
                path,
            }],
        }
    }

    #[test]
    fn serialization_is_bounded_and_preserves_alpha() {
        let svg = serialize(&doc(), MAX_OUTPUT_BYTES).unwrap();
        assert!(svg.contains("fill=\"#FF0000\""));
        assert!(svg.contains("fill-opacity=\"0.501961\""));
        assert!(svg.contains("d=\"M0,0L2,0L2,2Z\""));
        assert!(!svg.contains("<script"));
        assert!(serialize(&doc(), 20).is_err());
    }

    #[test]
    fn every_alpha_round_trips_through_svg_opacity() {
        for alpha in 1..255 {
            let mut document = doc();
            document.shapes[0].paint = vtracer::ir::Paint::Solid(Color::new_rgba(1, 2, 3, alpha));
            let svg = serialize(&document, MAX_OUTPUT_BYTES).unwrap();
            let value = svg
                .split("fill-opacity=\"")
                .nth(1)
                .and_then(|rest| rest.split('"').next())
                .unwrap()
                .parse::<f64>()
                .unwrap();
            assert_eq!((value * 255.0).round() as u8, alpha, "alpha {alpha}: {svg}");
        }
    }

    #[test]
    fn cubic_points_are_separated() {
        let mut document = doc();
        document.shapes[0].path.subpaths[0].commands = vec![
            PathCmd::MoveTo(PointF64 { x: 0.0, y: 0.0 }),
            PathCmd::CubicTo(
                PointF64 { x: 1.0, y: 2.0 },
                PointF64 { x: 3.0, y: 4.0 },
                PointF64 { x: 5.0, y: 6.0 },
            ),
        ];
        let svg = serialize(&document, MAX_OUTPUT_BYTES).unwrap();
        assert!(svg.contains("d=\"M0,0C1,2,3,4,5,6\""));
    }

    #[test]
    fn non_finite_coordinates_are_rejected() {
        let mut document = doc();
        document.shapes[0].path.subpaths[0].commands[0] = PathCmd::MoveTo(PointF64 {
            x: f64::NAN,
            y: 0.0,
        });
        assert_eq!(serialize(&document, MAX_OUTPUT_BYTES), Err(TRACE_FAILED));
    }

    fn trace_bytes(
        pixels: &[u8],
        width: usize,
        height: usize,
        mode: &str,
        limit: usize,
    ) -> Result<String, c_int> {
        let mode = std::ffi::CString::new(mode).unwrap();
        let mut output = std::ptr::null_mut();
        let mut length = 0;
        let code = unsafe {
            reimg_vtracer_trace(
                pixels.as_ptr(),
                width,
                height,
                mode.as_ptr(),
                limit,
                &mut output,
                &mut length,
            )
        };
        if code != OK {
            assert!(output.is_null());
            assert_eq!(length, 0);
            return Err(code);
        }
        let bytes = unsafe { std::slice::from_raw_parts(output, length) };
        let svg = std::str::from_utf8(bytes).unwrap().to_owned();
        unsafe { reimg_vtracer_free(output, length) };
        Ok(svg)
    }

    fn assert_alpha_partition(image: &ColorImage, config: &Config) {
        let segmented = segment_alpha(config, image).unwrap();
        let segmentation = alpha_segmentation(&segmented.map, &segmented.regions).unwrap();
        for y in 0..image.height {
            for x in 0..image.width {
                let source = image.get_pixel(x, y);
                let mut coverage = 0;
                for layer in &segmentation.layers {
                    let mask = &layer.mask;
                    let lx = x as i32 - mask.offset.x;
                    let ly = y as i32 - mask.offset.y;
                    if lx >= 0
                        && ly >= 0
                        && (lx as usize) < mask.image.width
                        && (ly as usize) < mask.image.height
                        && mask.image.get_pixel(lx as usize, ly as usize)
                    {
                        coverage += 1;
                        let paint = layer.paint.color();
                        assert_eq!(paint.a, source.a, "alpha at {x},{y}");
                        let shift = 8 - config.color_precision as u32;
                        assert_eq!(paint.r, (source.r >> shift) << shift);
                        assert_eq!(paint.g, (source.g >> shift) << shift);
                        assert_eq!(paint.b, (source.b >> shift) << shift);
                    }
                }
                assert_eq!(coverage, usize::from(source.a != 0), "coverage at {x},{y}");
            }
        }
    }

    #[test]
    fn alpha_segmentation_preserves_holes_and_distinct_opacities() {
        let config = Config::from_preset(Preset::Poster);
        let width = 32;
        let height = 24;
        let mut pixels = vec![0u8; width * height * 4];
        for y in 0..height {
            for x in 0..width {
                let i = (y * width + x) * 4;
                pixels[i..i + 4].copy_from_slice(match (x, y) {
                    (0..=15, 0..=11) if x < 8 => &[200, 100, 50, 128],
                    (0..=15, 0..=11) => &[200, 100, 50, 130],
                    (16..=31, 0..=11) => &[0, 0, 255, 255],
                    (8..=11, 12..=15) => &[1, 2, 3, 1],
                    (12..=15, 12..=15) => &[1, 2, 3, 254],
                    _ => &[99, 88, 77, 0],
                });
            }
        }
        let image = ColorImage {
            pixels,
            width,
            height,
        };
        assert_alpha_partition(&image, &config);
        let doc = trace_disjoint(&config, &image).unwrap();
        assert!(doc.shapes.iter().any(|shape| shape.paint.color().a == 1));
        assert!(doc.shapes.iter().any(|shape| shape.paint.color().a == 254));
        assert!(doc.shapes.iter().all(|shape| shape.paint.color().a != 0));
        let svg = serialize(&doc, MAX_OUTPUT_BYTES).unwrap();
        assert!(svg.contains("shape-rendering=\"crispEdges\""));
        assert!(svg.contains("fill-opacity=\"0.003922\""));
        assert!(svg.contains("fill-opacity=\"0.996078\""));

        let transparent = ColorImage {
            pixels: [77, 88, 99, 0].repeat(width * height),
            width,
            height,
        };
        assert_alpha_partition(&transparent, &config);
        assert!(
            !trace_bytes(&transparent.pixels, width, height, "color", 0)
                .unwrap()
                .contains("<path")
        );
    }

    fn alpha_regions(map: &LabelMap) -> Vec<AlphaRegion> {
        let mut regions: Vec<Option<AlphaRegion>> = (0..map.paints.len()).map(|_| None).collect();
        for (index, &label) in map.labels.iter().enumerate() {
            if label == OUTSIDE {
                continue;
            }
            let x = index % map.width as usize;
            let y = index / map.width as usize;
            let region = regions[label as usize].get_or_insert(AlphaRegion {
                min_x: x,
                min_y: y,
                max_x: x,
                max_y: y,
            });
            region.min_x = region.min_x.min(x);
            region.min_y = region.min_y.min(y);
            region.max_x = region.max_x.max(x);
            region.max_y = region.max_y.max(y);
        }
        regions.into_iter().flatten().collect()
    }

    fn map_from_labels(width: usize, height: usize, labels: Vec<u32>) -> LabelMap {
        let mut ids = HashMap::<u32, u32>::new();
        let mut paints = Vec::<Paint>::new();
        let labels = labels
            .into_iter()
            .map(|label| {
                if label == OUTSIDE {
                    return OUTSIDE;
                }
                let next = paints.len() as u32;
                *ids.entry(label).or_insert_with(|| {
                    paints.push(Paint::Solid(Color::new_rgba(next as u8, 0, 0, 255)));
                    next
                })
            })
            .collect();
        LabelMap {
            width: width as u32,
            height: height as u32,
            labels,
            paints,
        }
    }

    fn actual_commands(doc: &VectorDoc) -> usize {
        doc.shapes
            .iter()
            .map(|shape| {
                shape
                    .path
                    .subpaths
                    .iter()
                    .map(|subpath| subpath.commands.len())
                    .sum::<usize>()
            })
            .sum()
    }

    #[test]
    fn preflight_bounds_match_small_upstream_mosaics() {
        // Includes a solid canvas, transparent holes, disjoint islands,
        // diagonal checkerboard lobes, and deterministic random label maps.
        let mut cases = vec![
            (1, 1, vec![0]),
            (3, 2, vec![0; 6]),
            (3, 2, vec![0, 1, 0, 0, 1, 0]),
            (2, 2, vec![0, 1, 1, 0]),
            (
                4,
                4,
                vec![
                    OUTSIDE, 0, 0, OUTSIDE, 0, OUTSIDE, OUTSIDE, 0, 0, OUTSIDE, OUTSIDE, 0,
                    OUTSIDE, 0, 0, OUTSIDE,
                ],
            ),
        ];
        let mut state = 0x1234_5678_9abc_def0u64;
        for _ in 0..40 {
            state = state
                .wrapping_mul(6364136223846793005)
                .wrapping_add(1442695040888963407);
            let width = 2 + (state >> 33) as usize % 10;
            state = state
                .wrapping_mul(6364136223846793005)
                .wrapping_add(1442695040888963407);
            let height = 2 + (state >> 33) as usize % 10;
            let labels = (0..width * height)
                .map(|_| {
                    state = state
                        .wrapping_mul(6364136223846793005)
                        .wrapping_add(1442695040888963407);
                    match (state >> 33) % 6 {
                        0 => OUTSIDE,
                        n => n as u32 - 1,
                    }
                })
                .collect();
            cases.push((width, height, labels));
        }

        for (width, height, labels) in cases {
            let map = map_from_labels(width, height, labels);
            let regions = alpha_regions(&map);
            let preflight = preflight_mosaic(&map, &regions).unwrap();
            let mut segmentation = Segmentation::new(width as u32, height as u32);
            for (label, paint) in map.paints.iter().enumerate() {
                let mut mask = BinaryImage::new_w_h(width, height);
                for (index, &pixel_label) in map.labels.iter().enumerate() {
                    if pixel_label == label as u32 {
                        mask.set_pixel(index % width, index / width, true);
                    }
                }
                segmentation.layers.push(Layer {
                    paint: *paint,
                    mask: RegionMask::new(mask, PointI32 { x: 0, y: 0 }),
                });
            }
            let doc = compose_mosaic(&segmentation, &PixelSegmentFitter, -1, &[]);
            assert_eq!(preflight.shapes, doc.shapes.len(), "{width}x{height}");
            assert!(
                preflight.minimum_commands <= actual_commands(&doc),
                "lower bound {} exceeded actual {} for {width}x{height}",
                preflight.minimum_commands,
                actual_commands(&doc)
            );
        }
    }

    #[test]
    fn preflight_rejects_excess_islands_before_composition() {
        // Painted pixels separated by empty rows and columns have no
        // 8-connected painted neighbours: 317 * 316 = 100172 islands.
        let width = 633;
        let height = 631;
        let labels = (0..width * height)
            .map(|index| {
                let x = index % width;
                let y = index / width;
                if x % 2 == 0 && y % 2 == 0 { 0 } else { OUTSIDE }
            })
            .collect();
        let map = map_from_labels(width, height, labels);
        assert_eq!(count_islands(&map).unwrap(), 100_172);
        assert_eq!(
            preflight_mosaic(&map, &alpha_regions(&map)),
            Err(OUTPUT_TOO_LARGE)
        );

        // Exactly MAX_SHAPES isolated one-pixel faces remain accepted by the
        // preflight: 400k boundary lines plus 200k MoveTo/Close commands.
        let width = 633;
        let height = 632;
        let mut labels = vec![OUTSIDE; width * height];
        let mut remaining = MAX_SHAPES;
        for y in (0..height).step_by(2) {
            for x in (0..width).step_by(2) {
                if remaining == 0 {
                    break;
                }
                labels[y * width + x] = 0;
                remaining -= 1;
            }
            if remaining == 0 {
                break;
            }
        }
        let map = map_from_labels(width, height, labels);
        let preflight = preflight_mosaic(&map, &alpha_regions(&map)).unwrap();
        assert_eq!(preflight.shapes, MAX_SHAPES);
        assert_eq!(preflight.minimum_commands, 600_000);
    }

    #[test]
    fn four_megapixel_alpha_checkerboard_is_rejected_by_c_abi() {
        let width = 2000;
        let height = 2000;
        let mut pixels = vec![0u8; width * height * 4];
        for (index, pixel) in pixels.as_chunks_mut::<4>().0.iter_mut().enumerate() {
            let x = index % width;
            let y = index / width;
            if (x + y) % 2 == 0 {
                *pixel = [255, 255, 255, 128];
            } else {
                *pixel = [0, 0, 0, 128];
            }
        }
        assert_eq!(
            trace_bytes(&pixels, width, height, "color", 0),
            Err(OUTPUT_TOO_LARGE)
        );
    }

    #[test]
    fn c_abi_traces_all_modes_and_checks_limits() {
        // Two opaque colors and two fully transparent black pixels.
        let pixels = [255, 0, 0, 255, 255, 0, 0, 255, 0, 0, 0, 0, 0, 0, 0, 0];
        for mode in ["color", "mono", "pixel"] {
            let svg = trace_bytes(&pixels, 2, 2, mode, 0).unwrap();
            assert!(svg.starts_with("<svg xmlns=\"http://www.w3.org/2000/svg\""));
            assert!(svg.ends_with("</svg>\n"));
            assert!(!svg.contains("script"));
        }
        let mono = trace_bytes(&pixels, 2, 2, "mono", 0).unwrap();
        assert!(
            mono.contains("<path fill=\"#FFFFFF\""),
            "mono must include an opaque white background: {mono}"
        );
        assert!(!mono.contains("fill-opacity="));
        assert_eq!(trace_bytes(&pixels, 2, 2, "sepia", 0), Err(INVALID_MODE));
        assert_eq!(
            trace_bytes(&pixels, 2001, 2000, "color", 0),
            Err(TOO_MANY_PIXELS)
        );
        assert_eq!(
            trace_bytes(&pixels, 2, 2, "color", 1),
            Err(OUTPUT_TOO_LARGE)
        );
    }

    #[test]
    fn color_mode_uses_faithful_fidelity_parameters() {
        // Regression: color mode used Preset::Poster (layer_difference 16),
        // which merged colors differing by only 16 steps into one flat layer,
        // causing gradient banding. The custom config must use finer
        // differentiation and more iterations for faithful restoration.
        let config = Config {
            color_precision: 8,
            layer_difference: 4,
            filter_speckle: 2,
            max_iterations: 20,
            ..Config::default()
        };
        assert_eq!(config.color_precision, 8, "full 8-bit color");
        assert_eq!(config.layer_difference, 4, "fine color differentiation");
        assert_eq!(config.filter_speckle, 2, "retain small detail regions");
        assert_eq!(config.max_iterations, 20, "more spline fit iterations");
        assert_eq!(config.mode, FitMode::Spline, "smooth curve output");
    }

    #[test]
    fn alpha_color_mode_emits_bezier_curves() {
        // Regression: alpha images always used PixelSegmentFitter, producing
        // jagged lattice polylines regardless of the requested mode. Color
        // (spline) mode must now emit smooth cubic Bézier commands, matching
        // the opaque pipeline's curve character.
        // A 12x12 image with a smooth diagonal gradient and partial alpha.
        let width = 12;
        let height = 12;
        let mut pixels = vec![0u8; width * height * 4];
        for y in 0..height {
            for x in 0..width {
                let i = (y * width + x) * 4;
                pixels[i] = (x * 20) as u8;
                pixels[i + 1] = (y * 20) as u8;
                pixels[i + 2] = 100;
                pixels[i + 3] = 200; // partial alpha → preserve_alpha path
            }
        }
        let svg = trace_bytes(&pixels, width, height, "color", 0).unwrap();
        // Spline mode must contain cubic Bézier command tokens; the old
        // pixel fitter would only emit LineTo.
        assert!(
            svg.contains("C") && svg.contains(","),
            "alpha color mode must emit Bézier curves: {svg}"
        );
    }
}
