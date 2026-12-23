import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import type { Batch as BatchType, Row } from "../src/lib/batch.svelte.ts";
import type { JobFile, JobHandle } from "../src/lib/api/client.ts";
import { deferred, loadSvelteModule } from "./helpers.ts";

type BatchConstructor = new () => BatchType;
type Fetch = typeof globalThis.fetch;

let Batch: BatchConstructor;
let close: () => Promise<void>;
let originalFetch: Fetch;
let originalCreate: typeof URL.createObjectURL;
let originalRevoke: typeof URL.revokeObjectURL;
let originalDocument: typeof globalThis.document;
let saved: { bytes: string; name: string }[];
let revoked: string[];
let clicks: number;
let clickedName: string;

before(async () => {
  ({
    module: { Batch },
    close,
  } = await loadSvelteModule<{ Batch: BatchConstructor }>("/src/lib/batch.svelte.ts"));
  originalFetch = globalThis.fetch;
  originalCreate = URL.createObjectURL;
  originalRevoke = URL.revokeObjectURL;
  originalDocument = globalThis.document;
});

after(async () => {
  globalThis.fetch = originalFetch;
  URL.createObjectURL = originalCreate;
  URL.revokeObjectURL = originalRevoke;
  globalThis.document = originalDocument;
  await close();
});

beforeEach(() => {
  saved = [];
  revoked = [];
  clicks = 0;
  clickedName = "";
  URL.createObjectURL = (blob) => {
    void blob.text().then((bytes) => saved.push({ bytes, name: clickedName }));
    return `blob:batch-${saved.length}`;
  };
  URL.revokeObjectURL = (url) => revoked.push(url);
  const link = {
    href: "",
    download: "",
    hidden: false,
    click() {
      clicks++;
      clickedName = this.download;
    },
    remove() {},
  };
  globalThis.document = {
    createElement: (name: string) => {
      assert.equal(name, "a");
      return link;
    },
    body: { append: () => {} },
  } as unknown as Document;
});

const job: JobHandle = { id: "job", token: "token" };
const file: JobFile = {
  id: "file",
  index: 0,
  kind: "image",
  status: "done",
  source: "gradient.png",
  output: { format: "png", bytes: 4, width: 1, height: 1, name: "gradient.png" },
};
const row: Row = {
  key: file.id,
  name: "gradient.png",
  local: null,
  bytes: 5,
  status: "done",
  file,
  downloaded: false,
  error: "",
};

function readyBatch(): { batch: BatchType; row: Row } {
  const batch = new Batch();
  const readyRow = { ...row };
  batch.job = job;
  batch.jobStatus = "done";
  batch.rows = [readyRow];
  return { batch, row: readyRow };
}

function problem(status: number, code: string): Response {
  return new Response(JSON.stringify({ code }), {
    status,
    headers: { "Content-Type": "application/problem+json" },
  });
}

test("a failed file download is not marked and can be retried", async () => {
  let attempts = 0;
  globalThis.fetch = async (input) => {
    assert.match(String(input), /\/jobs\/job\/files\/file\/download$/);
    attempts++;
    return attempts === 1
      ? problem(503, "queue_full")
      : new Response("image", {
          headers: { "Content-Disposition": 'attachment; filename="server-name.png"' },
        });
  };
  const { batch, row: readyRow } = readyBatch();

  await batch.downloadFile(readyRow);
  assert.equal(attempts, 1);
  assert.equal(batch.rows[0]?.downloaded, false);
  assert.equal(batch.error, "queue_full");
  assert.equal(clicks, 0);
  assert.equal(batch.isDownloading(file.id), false);

  await batch.downloadFile(readyRow);
  assert.equal(attempts, 2);
  assert.equal(batch.rows[0]?.downloaded, true);
  assert.equal(batch.rows[0]?.file?.downloaded, true);
  assert.equal(batch.error, "");
  assert.equal(clicks, 1);
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.deepEqual(saved, [{ bytes: "image", name: "server-name.png" }]);
  assert.equal(revoked.length, 1);
});

test("a failed ZIP download is not marked and a retry saves the complete response", async () => {
  let attempts = 0;
  globalThis.fetch = async (input) => {
    assert.match(String(input), /\/jobs\/job\/download$/);
    attempts++;
    return attempts === 1
      ? problem(500, "internal")
      : new Response("zip-bytes", {
          headers: { "Content-Disposition": "attachment; filename*=UTF-8''results.zip" },
        });
  };
  const { batch } = readyBatch();

  await batch.downloadZip();
  assert.equal(batch.zipDownloaded, false);
  assert.equal(batch.error, "internal");
  assert.equal(clicks, 0);

  await batch.downloadZip();
  assert.equal(batch.zipDownloaded, true);
  assert.equal(batch.error, "");
  assert.equal(clicks, 1);
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.deepEqual(saved, [{ bytes: "zip-bytes", name: "results.zip" }]);
});

test("a late download preserves newer job-event data on the same row", async () => {
  const pending = deferred<Response>();
  globalThis.fetch = async () => pending.promise;
  const { batch, row: readyRow } = readyBatch();
  const downloading = batch.downloadFile(readyRow);
  const updated: JobFile = {
    ...file,
    status: "done",
    output: { format: "png", name: "new-event-name.png", bytes: 99, width: 1, height: 1 },
  };
  batch.rows = [{ ...readyRow, file: updated, bytes: 123 }];

  pending.resolve(new Response("image"));
  await downloading;
  assert.equal(batch.rows[0]?.file?.output?.name, "new-event-name.png");
  assert.equal(batch.rows[0]?.file?.output?.bytes, 99);
  assert.equal(batch.rows[0]?.file?.downloaded, true);
  assert.equal(batch.rows[0]?.bytes, 123);
});

test("reset invalidates a late download without saving or changing the new rows", async () => {
  const pending = deferred<Response>();
  globalThis.fetch = async () => pending.promise;
  const { batch, row: readyRow } = readyBatch();
  const downloading = batch.downloadFile(readyRow);
  assert.equal(batch.isDownloading(file.id), true);

  batch.reset();
  batch.rows = [{ ...row, key: "new-row", name: "new.png" }];
  pending.resolve(new Response("late"));
  await downloading;
  assert.equal(clicks, 0);
  assert.equal(batch.rows[0]?.downloaded, false);
  assert.equal(batch.rows[0]?.key, "new-row");
  assert.equal(batch.error, "");
  assert.equal(batch.isDownloading(file.id), false);
});
