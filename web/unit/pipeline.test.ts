// Unit tests for the pipeline builder; run with `pnpm test` (node:test,
// which runs TypeScript directly by stripping the types).
import assert from "node:assert/strict";
import { test } from "node:test";

import { expandPattern } from "../src/lib/naming.ts";
import {
  buildPipeline,
  defaultSettings,
  lossyFormats,
  outputFormats,
  supportedOutputFormat,
  supportedOutputFormats,
  type Settings,
} from "../src/lib/pipeline.ts";

function convertParams(s: Settings): unknown[] {
  return buildPipeline(s)
    .steps.filter((step) => step.op === "convert")
    .map((step) => ("params" in step ? step.params : undefined));
}

test("keep format ignores a lossless setting left over from WebP", () => {
  const s: Settings = {
    ...defaultSettings,
    format: "keep",
    compression: "quality",
    quality: 70,
    lossless: true,
  };
  for (const params of convertParams(s)) {
    assert.equal((params as { lossless?: boolean }).lossless, undefined);
    assert.equal((params as { quality?: number }).quality, 70);
  }
});

test("keep format with a target size applies it to WebP sources", () => {
  const s: Settings = {
    ...defaultSettings,
    format: "keep",
    compression: "size",
    targetKb: 200,
    lossless: true,
  };
  const webp = buildPipeline(s).steps.find(
    (step) => step.op === "convert" && "when" in step && step.when?.sourceFormat?.includes("webp"),
  );
  assert.ok(webp && "params" in webp);
  assert.deepEqual(webp.params, { format: "webp", targetSizeKb: 200 });
});

test("an explicit WebP output honours lossless", () => {
  const s: Settings = {
    ...defaultSettings,
    format: "webp",
    compression: "quality",
    lossless: true,
  };
  assert.deepEqual(convertParams(s), [{ format: "webp", lossless: true }]);
});

test("SVG is offered and defaults to color vector mode", () => {
  assert.ok(outputFormats.includes("svg"));
  assert.equal(defaultSettings.vectorMode, "color");
  assert.deepEqual(convertParams({ ...defaultSettings, format: "svg" }), [
    { format: "svg", vectorMode: "color" },
  ]);
});

test("SVG sends only its vector mode, even with leftover compression settings", () => {
  for (const vectorMode of ["color", "mono", "pixel"] as const) {
    for (const compression of ["auto", "quality", "size"] as const) {
      const s: Settings = {
        ...defaultSettings,
        format: "svg",
        vectorMode,
        compression,
        quality: 35,
        targetKb: 20,
        lossless: true,
      };
      assert.deepEqual(convertParams(s), [{ format: "svg", vectorMode }]);
    }
  }
});

test("vector mode is never sent for a non-SVG output", () => {
  const s: Settings = {
    ...defaultSettings,
    format: "jpeg",
    vectorMode: "pixel",
    compression: "quality",
    quality: 65,
  };
  assert.deepEqual(convertParams(s), [{ format: "jpeg", quality: 65 }]);
});

test("SVG keeps resize steps and batch names use the svg extension", () => {
  const s: Settings = {
    ...defaultSettings,
    format: "svg",
    vectorMode: "mono",
    resize: "width",
    resizeValue: 320,
  };
  assert.deepEqual(buildPipeline(s).steps, [
    { op: "autoOrient" },
    { op: "resize", params: { width: 320, mode: "fit", enlarge: false } },
    { op: "convert", params: { format: "svg", vectorMode: "mono" } },
  ]);
  assert.equal(
    expandPattern("{name}-{index}", {
      name: "gradient",
      index: 1,
      total: 2,
      width: 320,
      height: 240,
      format: "svg",
      date: new Date("2026-12-22T00:00:00Z"),
    }),
    "gradient-1.svg",
  );
});

test("SVG never sends metadata, while non-SVG restores the previous behavior", () => {
  const svg: Settings = {
    ...defaultSettings,
    format: "svg",
    keepMetadata: true,
    removeLocation: false,
  };
  assert.equal(buildPipeline(svg).metadata, undefined);
  assert.deepEqual(buildPipeline({ ...svg, format: "png" }).metadata, {
    keep: true,
    keepLocation: true,
  });
});

test("capabilities filter output menus and safely replace an unsupported format", () => {
  assert.deepEqual(supportedOutputFormats(["png", "jpeg"]), ["keep", "jpeg", "png"]);
  assert.equal(supportedOutputFormat("svg", ["png", "jpeg"]), "keep");
  assert.equal(supportedOutputFormat("png", ["png", "jpeg"]), "png");
  assert.equal(supportedOutputFormats(null), outputFormats);
  assert.deepEqual(supportedOutputFormats([]), ["keep"]);
});

test("location can be stripped while keeping other metadata", () => {
  const strip: Settings = { ...defaultSettings, keepMetadata: true, removeLocation: true };
  assert.deepEqual(buildPipeline(strip).metadata, { keep: true, keepLocation: false });
  const keep: Settings = { ...strip, removeLocation: false };
  assert.deepEqual(buildPipeline(keep).metadata, { keep: true, keepLocation: true });
});

test("ICO is offered without a quality setting and HEIC is not an output", () => {
  const formats: readonly string[] = outputFormats;
  const qualityFormats: ReadonlySet<string> = lossyFormats;
  assert.ok(formats.includes("ico"));
  assert.ok(!formats.includes("heic"));
  assert.ok(!qualityFormats.has("heic"));
  assert.ok(!qualityFormats.has("ico"));
});

test("ICO uses direct size choices without affecting other formats", () => {
  const ico: Settings = {
    ...defaultSettings,
    format: "ico",
    icoSize: 128,
    resize: "percent",
    resizeValue: 25,
  };
  assert.deepEqual(buildPipeline(ico).steps, [
    { op: "autoOrient" },
    { op: "resize", params: { longestEdge: 128, mode: "fit", enlarge: true } },
    { op: "convert", params: { format: "ico" } },
  ]);

  const automatic: Settings = { ...ico, icoSize: 0 };
  assert.deepEqual(buildPipeline(automatic).steps, [
    { op: "autoOrient" },
    { op: "convert", params: { format: "ico" } },
  ]);

  const png: Settings = { ...ico, format: "png" };
  assert.deepEqual(buildPipeline(png).steps, [
    { op: "autoOrient" },
    { op: "resize", params: { percent: 25, mode: "fit", enlarge: false } },
    { op: "convert", params: { format: "png" } },
  ]);
});
