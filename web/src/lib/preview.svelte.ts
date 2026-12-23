// Runs one image through the pipeline as a one-file job and keeps the
// result as a blob: the same bytes serve as preview and as download, so
// nothing is processed twice. A new run cancels the previous one.
import {
  ApiError,
  createJob,
  deleteJob,
  downloadBlob,
  uploadFile,
  waitForJob,
  type JobFile,
  type JobHandle,
  type Pipeline,
} from "./api/client";

export type PreviewState = "idle" | "working" | "done" | "error";

export class Preview {
  state = $state<PreviewState>("idle");
  url = $state("");
  /**
   * The same bytes as a generic binary type for the download link: browsers
   * that can show an image type (Firefox) may open it instead of saving it,
   * even with the download attribute.
   */
  downloadUrl = $state("");
  blob = $state<Blob | null>(null);
  output = $state<JobFile["output"] | null>(null);
  input = $state<JobFile["input"] | null>(null);
  error = $state("");
  errorDetail = $state("");

  private controller: AbortController | null = null;
  private job: JobHandle | null = null;
  private deletedJobs = new WeakSet<JobHandle>();
  /** Identifies the current run so a late response cannot replace a newer one. */
  private generation = 0;

  async run(file: File, name: string, pipeline: Pipeline): Promise<void> {
    this.reset();
    const generation = this.generation;
    const controller = new AbortController();
    this.controller = controller;
    const signal = controller.signal;
    let job: JobHandle | null = null;
    this.state = "working";

    const current = () =>
      this.generation === generation && this.controller === controller && !signal.aborted;
    const ownJob = () => {
      if (this.controller === controller && this.job === job) {
        this.job = null;
      }
      if (job) {
        this.deleteOnce(job);
      }
    };

    try {
      job = await createJob(pipeline, 1, undefined, signal);
      if (!current()) {
        ownJob();
        return;
      }
      this.job = job;
      await uploadFile(job, file, name, signal);
      if (!current()) {
        ownJob();
        return;
      }
      const done = await waitForJob(job, () => {}, signal);
      if (!current()) {
        ownJob();
        return;
      }
      const result = done.files[0];
      this.input = result?.input ?? null;
      if (!result || result.status !== "done" || !result.output) {
        this.fail(result?.error?.code ?? "unknown");
        ownJob();
        if (this.controller === controller) {
          this.controller = null;
        }
        return;
      }
      const blob = (await downloadBlob(job, undefined, signal)).blob;
      if (!current()) {
        ownJob();
        return;
      }
      // A successful one-file download removes the job on the server.
      if (this.controller === controller) {
        this.controller = null;
        this.job = null;
      }
      job = null;
      this.setResult(blob, result.output);
    } catch (err) {
      if (!current()) {
        ownJob();
        return;
      }
      ownJob();
      if (this.controller === controller) {
        this.controller = null;
      }
      if (err instanceof ApiError) {
        this.fail(err.code, err.problem?.errors?.map((e) => e.message).join("; ") ?? "");
      } else {
        this.fail("network");
      }
    }
  }

  private setResult(blob: Blob, output: NonNullable<JobFile["output"]>): void {
    this.blob = blob;
    this.output = output;
    this.url = URL.createObjectURL(blob);
    this.downloadUrl = URL.createObjectURL(new Blob([blob], { type: "application/octet-stream" }));
    this.state = "done";
  }

  private fail(code: string, detail = ""): void {
    this.state = "error";
    this.error = code;
    this.errorDetail = detail;
  }

  /** Stops a running preview and deletes its job on the server. */
  cancel(): void {
    // Invalidate first: abort listeners and late responses must not be able
    // to write state or delete a job belonging to a subsequent run.
    this.generation++;
    const controller = this.controller;
    const job = this.job;
    this.controller = null;
    this.job = null;
    controller?.abort();
    if (job) {
      this.deleteOnce(job);
    }
  }

  private deleteOnce(job: JobHandle): void {
    if (!this.deletedJobs.has(job)) {
      this.deletedJobs.add(job);
      void deleteJob(job);
    }
  }

  private clearResult(): void {
    for (const url of [this.url, this.downloadUrl]) {
      if (url) {
        URL.revokeObjectURL(url);
      }
    }
    this.url = "";
    this.downloadUrl = "";
    this.blob = null;
    this.output = null;
    this.input = null;
    this.error = "";
    this.errorDetail = "";
  }

  reset(): void {
    this.cancel();
    this.clearResult();
    this.state = "idle";
  }
}
