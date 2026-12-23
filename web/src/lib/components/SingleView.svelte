<script lang="ts">
  import type { Editor } from "../editor.svelte";
  import type { PickedFile } from "../files";
  import { changePercent, formatBytes, formatPercent } from "../format";
  import { errorText, numberLocale, t } from "../i18n/i18n.svelte";
  import { Preview } from "../preview.svelte";
  import Compare from "./Compare.svelte";
  import SettingsPanel from "./SettingsPanel.svelte";

  let {
    picked,
    editor,
    outputFormats = null,
    onreset,
  }: {
    picked: PickedFile;
    editor: Editor;
    outputFormats?: readonly string[] | null;
    onreset: () => void;
  } = $props();

  const preview = new Preview();
  const beforeUrl = $derived(URL.createObjectURL(picked.file));
  let beforeSize = $state<[number, number] | null>(null);

  $effect(() => {
    const url = beforeUrl;
    return () => URL.revokeObjectURL(url);
  });

  // Process again shortly after the last change of the settings. The pre-effect
  // cleanup clears the old result before the DOM can show it with new settings.
  $effect.pre(() => {
    const pipeline = $state.snapshot(editor.pipeline);
    const file = picked;
    const timer = setTimeout(() => void preview.run(file.file, file.path, pipeline), 500);
    return () => {
      clearTimeout(timer);
      preview.reset();
    };
  });

  $effect(() => () => preview.reset());

  // The source size for resize suggestions: the browser's size of the image
  // (already EXIF-oriented), or the server's for formats the browser cannot
  // show, such as HEIC.
  $effect(() => {
    const input = preview.input;
    editor.source = beforeSize
      ? { width: beforeSize[0], height: beforeSize[1] }
      : input?.width && input.height
        ? { width: input.width, height: input.height }
        : null;
  });

  const out = $derived(preview.output);
  const locale = $derived(numberLocale());
</script>

<div class="card overflow-hidden">
  <section class="min-w-0 space-y-5 p-5 sm:p-6" aria-label={picked.path}>
    <Compare
      before={beforeUrl}
      after={preview.url}
      afterFormat={out?.format ?? ""}
      working={preview.state === "working"}
      onbeforesize={(w, h) => (beforeSize = [w, h])}
    />

    <dl class="grid grid-cols-2 gap-4 text-sm">
      <div class="card p-5">
        <dt class="text-xs font-medium text-muted">{t("compare.before")}</dt>
        <dd class="mt-1 font-medium tabular-nums">
          {formatBytes(picked.file.size, locale)}
          {#if beforeSize}
            <span class="muted font-normal">
              · {t("info.dimensions", { w: beforeSize[0], h: beforeSize[1] })}
            </span>
          {/if}
        </dd>
      </div>
      <div class="card p-5">
        <dt class="text-xs font-medium text-muted">{t("compare.after")}</dt>
        <dd class="mt-1 font-medium tabular-nums" aria-live="polite">
          {#if out}
            {formatBytes(out.bytes, locale)}
            <span class="muted font-normal">
              · {t("info.dimensions", { w: out.width, h: out.height })}
            </span>
            <span class="muted block text-xs font-normal">
              {t("info.change", {
                percent: formatPercent(changePercent(picked.file.size, out.bytes), locale),
              })}
            </span>
          {:else}
            –
          {/if}
        </dd>
      </div>
    </dl>

    {#if preview.state === "error"}
      <div class="alert-danger" role="alert">
        {errorText(preview.error, preview.errorDetail)}
        <button
          type="button"
          class="btn-quiet text-danger underline underline-offset-2"
          onclick={() =>
            void preview.run(picked.file, picked.path, $state.snapshot(editor.pipeline))}
        >
          {t("single.retry")}
        </button>
      </div>
    {/if}

    <div class="flex flex-wrap items-center gap-3 pt-1">
      {#if preview.state === "done" && out}
        <a class="btn-primary" href={preview.downloadUrl} download={out.name}>
          <svg
            aria-hidden="true"
            viewBox="0 0 24 24"
            class="size-4"
            fill="none"
            stroke="currentColor"
            stroke-width="1.5"
          >
            <path
              stroke-linecap="round"
              stroke-linejoin="round"
              d="M12 4v12m0 0 4-4m-4 4-4-4M4 20h16"
            />
          </svg>
          {t("single.download", { name: out.name })}
        </a>
      {:else if preview.state !== "error"}
        <button type="button" class="btn-primary" disabled>{t("compare.working")}</button>
      {/if}
      <button type="button" class="btn-secondary" onclick={onreset}>{t("single.startOver")}</button>
    </div>
  </section>

  <SettingsPanel {editor} formats={outputFormats} />
</div>
