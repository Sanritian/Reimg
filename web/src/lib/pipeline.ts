// Builds pipeline documents (ADR 0009) from the quick settings of the UI.
// The pipeline JSON is the single source of truth: quick settings produce
// it, presets replace it, and the advanced editor edits it directly.
import type { Pipeline, Schemas } from "./api/client";

/** An output format of the API, or "keep" for each file's own format. */
export type OutputFormat = "keep" | Schemas["OutputFormat"];

/** SVG vectorization modes supported by Convert.params.vectorMode. */
export type VectorMode = NonNullable<Schemas["ConvertParams"]["vectorMode"]>;

/** The API's output formats in menu order, checked against the generated schema. */
const apiOutputFormats = {
  jpeg: true,
  png: true,
  webp: true,
  avif: true,
  jxl: true,
  gif: true,
  tiff: true,
  bmp: true,
  pdf: true,
  ico: true,
  svg: true,
} satisfies Record<Schemas["OutputFormat"], true>;

export const outputFormats: OutputFormat[] = [
  "keep",
  ...(Object.keys(apiOutputFormats) as OutputFormat[]),
];

/** Menu formats supported by this server, or the static list before caps load. */
export function supportedOutputFormats(formats: readonly string[] | null): OutputFormat[] {
  if (formats === null) {
    return outputFormats;
  }
  const supported = new Set(formats);
  return outputFormats.filter((format) => format === "keep" || supported.has(format));
}

/** A valid controlled-select value when capabilities remove the current format. */
export function supportedOutputFormat(
  current: OutputFormat,
  formats: readonly string[] | null,
): OutputFormat {
  const available = supportedOutputFormats(formats);
  return available.includes(current) ? current : (available[0] ?? "keep");
}

/** Formats with a quality setting. */
export const lossyFormats = new Set<OutputFormat>(["jpeg", "webp", "avif", "jxl", "pdf"]);
/** Formats with an optional lossless mode. */
export const losslessFormats = new Set<OutputFormat>(["webp", "jxl"]);
/** Formats without a target-size setting. */
export const noTargetSizeFormats = new Set<OutputFormat>(["gif", "tiff", "bmp", "ico", "svg"]);

export type ResizeMode = "none" | "width" | "height" | "longest" | "percent";
/** ICO's largest entry; zero keeps the source size. */
export const icoSizes = [16, 32, 48, 64, 128, 256] as const;
export type ICOSize = 0 | (typeof icoSizes)[number];
export type Aspect = "none" | "1:1" | "4:3" | "3:2" | "16:9" | "4:5";
export type Gravity =
  | "north"
  | "northeast"
  | "east"
  | "southeast"
  | "south"
  | "southwest"
  | "west"
  | "northwest"
  | "center";

export interface Settings {
  format: OutputFormat;
  /** "quality" uses quality; "size" uses targetKb; "auto" uses neither. */
  compression: "auto" | "quality" | "size";
  quality: number;
  targetKb: number;
  lossless: boolean;
  vectorMode: VectorMode;
  resize: ResizeMode;
  resizeValue: number;
  icoSize: ICOSize;
  crop: Aspect;
  rotate: 0 | 90 | 180 | 270;
  flip: "none" | "horizontal" | "vertical";
  keepMetadata: boolean;
  removeLocation: boolean;
  watermark: boolean;
  watermarkText: string;
  watermarkPosition: Gravity;
  watermarkOpacity: number;
}

export const defaultSettings: Settings = {
  format: "keep",
  compression: "auto",
  quality: 80,
  targetKb: 500,
  lossless: false,
  vectorMode: "color",
  resize: "none",
  resizeValue: 1920,
  icoSize: 0,
  crop: "none",
  rotate: 0,
  flip: "none",
  keepMetadata: false,
  removeLocation: true,
  watermark: false,
  watermarkText: "",
  watermarkPosition: "southeast",
  watermarkOpacity: 0.5,
};

/** Width and height of an image in pixels. */
export interface Size {
  width: number;
  height: number;
}

/** The suggested percentage when the percent mode is chosen. */
export const defaultResizePercent = 50;

/**
 * The value suggested when a resize mode is chosen: half the size in percent
 * mode, otherwise the matching dimension of the source image, so the user
 * starts from the original instead of an arbitrary number. Without a known
 * source size, the pixel modes fall back to the default value.
 */
export function suggestResizeValue(mode: ResizeMode, source: Size | null): number {
  switch (mode) {
    case "percent":
      return defaultResizePercent;
    case "width":
      return source?.width ?? defaultSettings.resizeValue;
    case "height":
      return source?.height ?? defaultSettings.resizeValue;
    case "longest":
      return source ? Math.max(source.width, source.height) : defaultSettings.resizeValue;
    default:
      return defaultSettings.resizeValue;
  }
}

type Step = Pipeline["steps"][number];

function encoderParams(s: Settings, format: OutputFormat): Record<string, unknown> {
  const params: Record<string, unknown> = { format };
  // SVG has no raster compression settings. Return before any leftover
  // compression or lossless choice can add an invalid parameter.
  if (format === "svg") {
    params.vectorMode = s.vectorMode;
    return params;
  }
  // Lossless is offered only for an explicit WebP or JPEG XL output; with
  // "keep format" a value left over from an earlier choice must not
  // override the chosen quality or target size.
  if (s.format !== "keep" && losslessFormats.has(format) && s.lossless) {
    params.lossless = true;
  } else if (s.compression === "quality" && lossyFormats.has(format)) {
    params.quality = s.quality;
  } else if (s.compression === "size") {
    params.targetSizeKb = s.targetKb;
  }
  return params;
}

/** The pipeline for the quick settings. */
export function buildPipeline(s: Settings): Pipeline {
  const steps: Step[] = [{ op: "autoOrient" } as Step];
  if (s.crop !== "none") {
    const [w, h] = s.crop.split(":").map(Number);
    steps.push({ op: "crop", params: { aspectRatio: { width: w, height: h } } } as Step);
  }
  if (s.format === "ico" && s.icoSize > 0) {
    // ICO sizes are a direct choice, not another width/height mode. An
    // explicit larger size may enlarge the source; "automatic" never does.
    steps.push({
      op: "resize",
      params: { longestEdge: s.icoSize, mode: "fit", enlarge: true },
    } as Step);
  } else if (s.format !== "ico" && s.resize !== "none" && s.resizeValue > 0) {
    const key = { width: "width", height: "height", longest: "longestEdge", percent: "percent" }[
      s.resize
    ];
    steps.push({
      op: "resize",
      params: { [key]: s.resizeValue, mode: "fit", enlarge: false },
    } as Step);
  }
  if (s.rotate !== 0) {
    steps.push({ op: "rotate", params: { angle: s.rotate } } as Step);
  }
  if (s.flip !== "none") {
    steps.push({ op: "flip", params: { direction: s.flip } } as Step);
  }
  if (s.watermark && s.watermarkText.trim() !== "") {
    steps.push({
      op: "watermark",
      params: {
        text: s.watermarkText.trim(),
        position: s.watermarkPosition,
        opacity: s.watermarkOpacity,
      },
    } as Step);
  }
  if (s.format !== "keep") {
    steps.push({ op: "convert", params: encoderParams(s, s.format) } as Step);
  } else if (s.compression !== "auto") {
    // Keep each file's format but apply the compression: one conditional
    // step per source format (HEIC and HEIF become JPEG, as without a
    // convert step).
    const same: [string[], OutputFormat][] = [
      [["jpeg", "heif"], "jpeg"],
      [["webp"], "webp"],
      [["avif"], "avif"],
      [["jxl"], "jxl"],
      [["png"], "png"],
    ];
    for (const [sources, format] of same) {
      if (s.compression === "quality" && !lossyFormats.has(format)) {
        continue;
      }
      steps.push({
        op: "convert",
        when: { sourceFormat: sources },
        params: encoderParams(s, format),
      } as Step);
    }
  }
  const pipeline: Pipeline = { version: 1, colorSpace: "srgb", steps };
  if (s.format !== "svg" && s.keepMetadata) {
    pipeline.metadata = { keep: true, keepLocation: !s.removeLocation };
  }
  return pipeline;
}
