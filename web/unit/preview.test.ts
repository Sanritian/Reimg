import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import type { Preview as PreviewType } from "../src/lib/preview.svelte.ts";
import type { Job, JobFile } from "../src/lib/api/client.ts";
import { deferred, loadSvelteModule } from "./helpers.ts";

type PreviewConstructor = new () => PreviewType;
type Fetch = typeof globalThis.fetch;

let Preview: PreviewConstructor;
let close: () => Promise<void>;
let originalFetch: Fetch;
let originalCreate: typeof URL.createObjectURL;
let originalRevoke: typeof URL.revokeObjectURL;
let revoked: string[];
let nextUrl: number;

before(async () => {
  ({
    module: { Preview },
    close,
  } = await loadSvelteModule<{
    Preview: PreviewConstructor;
  }>("/src/lib/preview.svelte.ts"));
  originalFetch = globalThis.fetch;
  originalCreate = URL.createObjectURL;
  originalRevoke = URL.revokeObjectURL;
});

after(async () => {
  globalThis.fetch = originalFetch;
  URL.createObjectURL = originalCreate;
  URL.revokeObjectURL = originalRevoke;
  await close();
});

beforeEach(() => {
  revoked = [];
  nextUrl = 0;
  URL.createObjectURL = () => `blob:test-${++nextUrl}`;
  URL.revokeObjectURL = (url) => revoked.push(url);
});

const pipeline = { version: 1, steps: [] } as const;
const file = new File(["image"], "image.png", { type: "image/png" });

function output(name: string): NonNullable<JobFile["output"]> {
  return { format: "png", bytes: 3, width: 1, height: 1, name };
}

function doneJob(id: string, name: string): Job {
  return {
    id,
    status: "done",
    expectedFiles: 1,
    createdAt: "2026-01-01T00:00:00Z",
    expiresAt: "2026-01-01T01:00:00Z",
    files: [
      {
        id: `${id}-file`,
        index: 0,
        kind: "image",
        status: "done",
        input: { format: "png", bytes: 5, width: 1, height: 1 },
        output: output(name),
      },
    ],
  };
}

function jobId(url: string): string {
  const id = url.split("/").at(-1);
  assert.ok(id);
  return id;
}

function parentJobId(url: string): string {
  const id = url.split("/").at(-2);
  assert.ok(id);
  return id;
}

function response(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

test("a late old run cannot overwrite a new result or delete its job", async () => {
  const firstCreate = deferred<Response>();
  const secondCreate = deferred<Response>();
  const deleted: string[] = [];
  let creates = 0;
  globalThis.fetch = async (input, init) => {
    const url = String(input);
    if (url.endsWith("/api/v1/jobs") && init?.method === "POST") {
      return ++creates === 1 ? firstCreate.promise : secondCreate.promise;
    }
    if (init?.method === "DELETE") {
      deleted.push(url);
      return response({});
    }
    if (url.endsWith("/files") && init?.method === "POST") {
      const id = parentJobId(url);
      return response(doneJob(id, `${id}.png`).files[0]);
    }
    if (!init?.method && /\/api\/v1\/jobs\/[^/]+$/.test(url)) {
      const id = jobId(url);
      return response(doneJob(id, `${id}.png`));
    }
    if (url.endsWith("/download")) {
      const id = parentJobId(url);
      return new Response(`${id}-bytes`);
    }
    throw new Error(`unexpected request: ${init?.method ?? "GET"} ${url}`);
  };

  const preview = new Preview();
  const first = preview.run(file, "first.png", pipeline);
  const second = preview.run(file, "second.png", pipeline);
  secondCreate.resolve(response({ job: doneJob("new", "new.png"), token: "new-token" }, 201));
  await second;
  assert.equal(preview.state, "done");
  assert.equal(preview.output?.name, "new.png");
  assert.equal(preview.blob?.size, "new-bytes".length);
  const newUrls = [preview.url, preview.downloadUrl];

  // Resolve the old request even though its signal was aborted. Real fetch
  // normally rejects; this deliberately models a non-cooperative transport.
  firstCreate.resolve(response({ job: doneJob("old", "old.png"), token: "old-token" }, 201));
  await first;
  assert.equal(preview.state, "done");
  assert.equal(preview.output?.name, "new.png");
  assert.deepEqual([preview.url, preview.downloadUrl], newUrls);
  assert.ok(!deleted.some((url) => url.endsWith("/jobs/new")));
  assert.ok(deleted.some((url) => url.endsWith("/jobs/old")));
  assert.deepEqual(revoked, []);

  preview.reset();
  assert.equal(preview.state, "idle");
  assert.equal(preview.output, null);
  assert.equal(preview.input, null);
  assert.equal(preview.blob, null);
  assert.equal(preview.url, "");
  assert.equal(preview.downloadUrl, "");
  assert.deepEqual(new Set(revoked), new Set(newUrls));
});

test("run immediately clears an earlier result and reset invalidates pending work", async () => {
  const pendingCreate = deferred<Response>();
  const deleted: string[] = [];
  globalThis.fetch = async (input, init) => {
    const url = String(input);
    if (url.endsWith("/api/v1/jobs") && init?.method === "POST") {
      return response({ job: doneJob("done", "done.png"), token: "token" }, 201);
    }
    if (url.endsWith("/files") && init?.method === "POST") {
      return response(doneJob("done", "done.png").files[0]);
    }
    if (!init?.method && /\/api\/v1\/jobs\/[^/]+$/.test(url)) {
      return response(doneJob("done", "done.png"));
    }
    if (url.endsWith("/download")) {
      return new Response("done");
    }
    if (init?.method === "DELETE") {
      deleted.push(url);
      return response({});
    }
    throw new Error(`unexpected request: ${init?.method ?? "GET"} ${url}`);
  };

  const preview = new Preview();
  await preview.run(file, "done.png", pipeline);
  const oldUrls = [preview.url, preview.downloadUrl];
  assert.equal(preview.state, "done");

  // Use a separate fetch implementation for a run that never resolves.
  globalThis.fetch = async (input, init) => {
    if (String(input).endsWith("/api/v1/jobs") && init?.method === "POST") {
      return pendingCreate.promise;
    }
    if (init?.method === "DELETE") {
      deleted.push(String(input));
      return response({});
    }
    throw new Error("unexpected request");
  };
  const pending = preview.run(file, "pending.png", pipeline);
  assert.equal(preview.state, "working");
  assert.equal(preview.output, null);
  assert.equal(preview.input, null);
  assert.equal(preview.blob, null);
  assert.equal(preview.error, "");
  assert.deepEqual(new Set(revoked), new Set(oldUrls));

  preview.reset();
  assert.equal(preview.state, "idle");
  pendingCreate.resolve(response({ job: doneJob("late", "late.png"), token: "late" }, 201));
  await pending;
  assert.equal(preview.state, "idle");
  assert.equal(preview.output, null);
  assert.ok(deleted.some((url) => url.endsWith("/jobs/late")));
});

test("an old failure cannot replace a newer error or remove the new job", async () => {
  const firstCreate = deferred<Response>();
  let creates = 0;
  const deleted: string[] = [];
  globalThis.fetch = async (input, init) => {
    const url = String(input);
    if (url.endsWith("/api/v1/jobs") && init?.method === "POST") {
      creates++;
      if (creates === 1) {
        return firstCreate.promise;
      }
      return response({ job: doneJob("new", "new.png"), token: "new" }, 201);
    }
    if (url.endsWith("/files") && init?.method === "POST") {
      return new Response(null, { status: 500 });
    }
    if (init?.method === "DELETE") {
      deleted.push(url);
      return response({});
    }
    throw new Error(`unexpected request: ${init?.method ?? "GET"} ${url}`);
  };

  const preview = new Preview();
  const first = preview.run(file, "old.png", pipeline);
  const second = preview.run(file, "new.png", pipeline);
  await second;
  assert.equal(preview.state, "error");
  assert.equal(preview.error, "unknown");
  firstCreate.resolve(response({ job: doneJob("old", "old.png"), token: "old" }, 201));
  await first;
  assert.equal(preview.state, "error");
  assert.equal(preview.output, null);
  assert.equal(deleted.filter((url) => url.endsWith("/jobs/new")).length, 1);
  assert.ok(deleted.some((url) => url.endsWith("/jobs/old")));
});
