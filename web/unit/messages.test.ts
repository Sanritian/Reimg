import assert from "node:assert/strict";
import { test } from "node:test";
import { de, en, zh, type MessageKey } from "../src/lib/i18n/messages.ts";

test("SVG explanations exist in English, German, and Chinese", () => {
  const keys = [
    "settings.svgFirstFrame",
    "settings.svgAlpha",
    "settings.svgMetadata",
    "settings.svgLimits",
  ] as const satisfies readonly MessageKey[];
  for (const key of keys) {
    assert.ok(en[key].length > 0);
    assert.ok(de[key].length > 0);
    assert.ok(zh[key].length > 0);
  }
  assert.match(en["settings.svgFirstFrame"], /processed first frame/);
  assert.match(en["settings.svgAlpha"], /exact pixel boundaries/);
  assert.match(en["settings.svgAlpha"], /white background/);
  assert.match(en["settings.svgMetadata"], /EXIF, XMP, or GPS/);
  assert.match(en["settings.svgLimits"], /4,000,000 pixels/);
  assert.match(en["settings.svgLimits"], /2000 px/);
  assert.match(en["settings.svgLimits"], /actual width and height/);
  assert.match(de["settings.svgMetadata"], /EXIF-, XMP- oder GPS-Metadaten/);
  assert.match(zh["settings.svgFirstFrame"], /处理后的首帧/);
  assert.match(zh["settings.svgAlpha"], /精确像素边界/);
  assert.match(zh["settings.svgAlpha"], /白色底/);
  assert.match(zh["settings.svgMetadata"], /永不复制 EXIF、XMP 或 GPS/);
  assert.match(zh["settings.svgLimits"], /4,000,000 像素/);
  assert.match(zh["settings.svgLimits"], /2000 px/);
  assert.match(zh["settings.svgLimits"], /实际宽高/);
});

test("all locales have exactly the same message keys", () => {
  assert.deepEqual(Object.keys(de).sort(), Object.keys(en).sort());
  assert.deepEqual(Object.keys(zh).sort(), Object.keys(en).sort());
});
