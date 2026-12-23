import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type { nameFilter as NameFilter } from "../src/lib/files.ts";
import { loadSvelteModule } from "./helpers.ts";

let nameFilter: typeof NameFilter;
let close: () => Promise<void>;

before(async () => {
  ({
    module: { nameFilter },
    close,
  } = await loadSvelteModule<{
    nameFilter: typeof NameFilter;
  }>("/src/lib/files.ts"));
});

after(() => close());

test("HEIC/HEIF input names are accepted without claiming successful decoding", () => {
  const filter = nameFilter(["heif"]);
  assert.equal(filter("photo.heic"), "keep");
  assert.equal(filter("photo.HEIF"), "keep");
  assert.equal(filter("photo.hif"), "keep");
  assert.equal(filter("folder/photo.HeIc"), "keep");
  assert.equal(filter("photo.png"), "remove");
});

test("an unavailable input format is filtered after capabilities load", () => {
  const filter = nameFilter(["png"]);
  assert.equal(filter("photo.heic"), "remove");
  assert.equal(filter("photo.png"), "keep");
});
