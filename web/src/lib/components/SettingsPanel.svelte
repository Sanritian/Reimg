<script lang="ts">
  import type { Editor } from "../editor.svelte";
  import { t } from "../i18n/i18n.svelte";
  import type { MessageKey } from "../i18n/messages";
  import {
    icoSizes,
    losslessFormats,
    lossyFormats,
    noTargetSizeFormats,
    supportedOutputFormats,
    type Aspect,
    type Gravity,
    type ResizeMode,
    type VectorMode,
  } from "../pipeline";
  import { expandPattern, type ExampleVars } from "../naming";

  let {
    editor,
    formats = null,
    naming = false,
    example = null,
  }: {
    editor: Editor;
    formats?: readonly string[] | null;
    naming?: boolean;
    example?: ExampleVars | null;
  } = $props();

  const s = $derived(editor.settings);
  const availableFormats = $derived(supportedOutputFormats(formats));
  const aspects: Aspect[] = ["none", "1:1", "4:3", "3:2", "16:9", "4:5"];
  const positions: Gravity[] = [
    "northwest",
    "north",
    "northeast",
    "west",
    "center",
    "east",
    "southwest",
    "south",
    "southeast",
  ];
  const resizeModes: [ResizeMode, MessageKey][] = [
    ["none", "settings.resizeNone"],
    ["width", "settings.resizeWidth"],
    ["height", "settings.resizeHeight"],
    ["longest", "settings.resizeLongest"],
    ["percent", "settings.resizePercent"],
  ];
  const vectorModes: [VectorMode, MessageKey][] = [
    ["color", "settings.vectorColor"],
    ["mono", "settings.vectorMono"],
    ["pixel", "settings.vectorPixel"],
  ];

  function rotate(delta: 90 | -90) {
    s.rotate = ((((s.rotate + delta) % 360) + 360) % 360) as 0 | 90 | 180 | 270;
  }

  const patternMessage = $derived.by(() => {
    const p = editor.patternProblem;
    if (!p) {
      return "";
    }
    if (p.kind === "length") {
      return t("batch.patternLength");
    }
    if (p.kind === "unmatched") {
      return t("batch.patternUnmatched", { brace: p.brace });
    }
    return t("batch.patternUnknown", { placeholder: `{${p.name}}` });
  });
</script>

<section aria-label={t("settings.title")} class="divide-y divide-line border-t border-line">
  <div class="space-y-3 p-4 sm:p-5">
    <div class="form-row">
      <label class="label" for="format">{t("settings.format")}</label>
      <select
        id="format"
        class="field"
        bind:value={s.format}
        onchange={() => {
          if (
            (s.compression === "quality" && s.format !== "keep" && !lossyFormats.has(s.format)) ||
            (s.compression === "size" && noTargetSizeFormats.has(s.format))
          ) {
            s.compression = "auto";
          }
          if (!losslessFormats.has(s.format)) {
            s.lossless = false;
          }
        }}
      >
        {#each availableFormats as f (f)}
          <option value={f}>{f === "keep" ? t("settings.formatKeep") : f}</option>
        {/each}
      </select>
    </div>
    {#if losslessFormats.has(s.format)}
      <label class="form-offset flex items-center gap-2 text-sm">
        <input type="checkbox" bind:checked={s.lossless} class="size-4 accent-primary" />
        {t("settings.lossless")}
      </label>
    {/if}
    {#if s.format !== "svg" && (!s.lossless || !losslessFormats.has(s.format))}
      <div class="form-row">
        <span class="label" id="compression-label">{t("settings.compression")}</span>
        <div class="segmented" role="radiogroup" aria-labelledby="compression-label">
          <label class="segment">
            <input type="radio" value="auto" bind:group={s.compression} />
            <span>{t("settings.compressionAuto")}</span>
          </label>
          {#if s.format === "keep" || lossyFormats.has(s.format)}
            <label class="segment">
              <input type="radio" value="quality" bind:group={s.compression} />
              <span>{t("settings.compressionQuality")}</span>
            </label>
          {/if}
          {#if !noTargetSizeFormats.has(s.format)}
            <label class="segment">
              <input type="radio" value="size" bind:group={s.compression} />
              <span>{t("settings.compressionSize")}</span>
            </label>
          {/if}
        </div>
      </div>
      {#if s.compression === "quality" && (s.format === "keep" || lossyFormats.has(s.format))}
        <div class="form-row">
          <label class="label" for="quality">{t("settings.quality", { value: s.quality })}</label>
          <input
            id="quality"
            type="range"
            min="1"
            max="100"
            bind:value={s.quality}
            class="w-full accent-primary"
          />
        </div>
      {:else if s.compression === "size" && !noTargetSizeFormats.has(s.format)}
        <div class="form-row">
          <label class="label" for="target">{t("settings.targetKb")}</label>
          <input
            id="target"
            type="number"
            min="1"
            max="1048576"
            bind:value={s.targetKb}
            class="field"
          />
        </div>
      {/if}
    {/if}
    {#if s.format === "ico"}
      <div class="form-row">
        <span class="label" id="ico-size-label">{t("settings.icoSize")}</span>
        <div class="segmented ico-sizes" role="radiogroup" aria-labelledby="ico-size-label">
          <label class="segment">
            <input type="radio" value={0} bind:group={s.icoSize} />
            <span>{t("settings.icoAuto")}</span>
          </label>
          {#each icoSizes as size (size)}
            <label class="segment">
              <input type="radio" value={size} bind:group={s.icoSize} />
              <span>{size}</span>
            </label>
          {/each}
        </div>
      </div>
      <p class="muted form-offset text-xs">{t("settings.icoSizeNote")}</p>
    {:else}
      <div class="form-row">
        <label class="label" for="resize">{t("settings.resize")}</label>
        <select
          id="resize"
          class="field"
          value={s.resize}
          onchange={(e) => editor.setResize(e.currentTarget.value as ResizeMode)}
        >
          {#each resizeModes as [mode, key] (mode)}
            <option value={mode}>{t(key)}</option>
          {/each}
        </select>
      </div>
      {#if s.resize !== "none"}
        <div class="form-row">
          <label class="label" for="resize-value">
            {s.resize === "percent"
              ? t("settings.resizeValuePercent")
              : t("settings.resizeValuePx")}
          </label>
          <input
            id="resize-value"
            type="number"
            min="1"
            max={s.resize === "percent" ? 100 : 65535}
            bind:value={s.resizeValue}
            class="field"
          />
        </div>
        <p class="muted form-offset text-xs">{t("settings.resizeNote")}</p>
      {/if}
    {/if}
  </div>

  <details class="settings-more p-4 sm:p-5">
    <summary
      class="flex cursor-pointer list-none items-center justify-between gap-3 text-sm font-medium text-ink"
    >
      <span>{t("settings.more")}</span>
      <svg
        aria-hidden="true"
        viewBox="0 0 24 24"
        class="settings-chevron size-4 shrink-0 text-muted"
        fill="none"
        stroke="currentColor"
        stroke-width="1.5"
      >
        <path stroke-linecap="round" stroke-linejoin="round" d="m6 9 6 6 6-6" />
      </svg>
    </summary>

    <div class="mt-4 space-y-4">
      {#if s.format === "svg"}
        <div class="form-row">
          <span class="label" id="vector-mode-label">{t("settings.vectorMode")}</span>
          <div class="segmented" role="radiogroup" aria-labelledby="vector-mode-label">
            {#each vectorModes as [mode, key] (mode)}
              <label class="segment">
                <input type="radio" value={mode} bind:group={s.vectorMode} />
                <span>{t(key)}</span>
              </label>
            {/each}
          </div>
        </div>
        <div class="muted form-offset space-y-1 text-xs">
          <p>{t("settings.svgFirstFrame")}</p>
          <p>{t("settings.svgAlpha")}</p>
          <p>{t("settings.svgMetadata")}</p>
          <p>{t("settings.svgLimits")}</p>
        </div>
      {/if}

      <div class="form-row">
        <label class="label" for="crop">{t("settings.crop")}</label>
        <select id="crop" class="field" bind:value={s.crop}>
          {#each aspects as a (a)}
            <option value={a}>{a === "none" ? t("settings.cropNone") : a}</option>
          {/each}
        </select>
      </div>

      <div class="grid grid-cols-2 gap-3">
        <div>
          <span class="label">{t("settings.rotate")}</span>
          <div class="flex items-center gap-1">
            <button
              type="button"
              class="btn-secondary px-3 py-2"
              aria-label={t("settings.rotateLeft")}
              onclick={() => rotate(-90)}
            >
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
                  d="M9 15 3 9m0 0 6-6M3 9h12a6 6 0 0 1 0 12h-3"
                />
              </svg>
            </button>
            <button
              type="button"
              class="btn-secondary px-3 py-2"
              aria-label={t("settings.rotateRight")}
              onclick={() => rotate(90)}
            >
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
                  d="m15 15 6-6m0 0-6-6m6 6H9a6 6 0 0 0 0 12h3"
                />
              </svg>
            </button>
            <span class="ml-1 text-sm tabular-nums" aria-live="polite">
              {t("settings.rotation", { angle: s.rotate })}
            </span>
          </div>
        </div>
        <div>
          <label class="label" for="flip">{t("settings.flip")}</label>
          <select id="flip" class="field" bind:value={s.flip}>
            <option value="none">{t("settings.flipNone")}</option>
            <option value="horizontal">{t("settings.flipHorizontal")}</option>
            <option value="vertical">{t("settings.flipVertical")}</option>
          </select>
        </div>
      </div>

      <div class="space-y-3 border-t border-line pt-4">
        {#if s.format !== "svg"}
          <label class="flex items-start gap-2 text-sm">
            <input
              type="checkbox"
              bind:checked={s.keepMetadata}
              class="mt-0.5 size-4 accent-primary"
            />
            <span>
              {t("settings.metadata")}
              <span class="muted block text-xs">{t("settings.metadataNote")}</span>
            </span>
          </label>
          {#if s.keepMetadata}
            <label class="form-offset flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                bind:checked={s.removeLocation}
                class="size-4 accent-primary"
              />
              {t("settings.removeLocation")}
            </label>
          {/if}
        {/if}
        <label class="flex items-center gap-2 text-sm">
          <input type="checkbox" bind:checked={s.watermark} class="size-4 accent-primary" />
          {t("settings.watermark")}
        </label>
        {#if s.watermark}
          <div class="form-row">
            <label class="label" for="wm-text">{t("settings.watermarkText")}</label>
            <input
              id="wm-text"
              type="text"
              maxlength="200"
              bind:value={s.watermarkText}
              class="field"
            />
          </div>
          <div class="grid grid-cols-2 gap-3">
            <div>
              <label class="label" for="wm-position">{t("settings.watermarkPosition")}</label>
              <select id="wm-position" class="field" bind:value={s.watermarkPosition}>
                {#each positions as p (p)}
                  <option value={p}>{t(`position.${p}`)}</option>
                {/each}
              </select>
            </div>
            <div>
              <label class="label" for="wm-opacity">
                {t("settings.watermarkOpacity", { value: Math.round(s.watermarkOpacity * 100) })}
              </label>
              <input
                id="wm-opacity"
                type="range"
                min="0.05"
                max="1"
                step="0.05"
                bind:value={s.watermarkOpacity}
                class="w-full accent-primary"
              />
            </div>
          </div>
        {/if}
      </div>

      {#if naming}
        <div class="space-y-3 border-t border-line pt-4">
          <h3 class="section-title">{t("batch.naming")}</h3>
          <div>
            <label class="label" for="pattern">{t("batch.pattern")}</label>
            <input
              id="pattern"
              type="text"
              maxlength="200"
              bind:value={editor.pattern}
              class="field font-mono"
              aria-invalid={patternMessage !== ""}
              aria-describedby="pattern-hint pattern-status"
            />
            <p id="pattern-hint" class="muted mt-1 text-xs">{t("batch.patternHint")}</p>
            <p id="pattern-status" class="mt-1 text-xs break-all" aria-live="polite">
              {#if patternMessage}
                <span class="text-danger">{patternMessage}</span>
              {:else if example}
                <span class="muted">
                  {t("batch.patternExample", { example: expandPattern(editor.pattern, example) })}
                </span>
              {/if}
            </p>
          </div>
          <label class="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              bind:checked={editor.keepFolders}
              class="size-4 accent-primary"
            />
            {t("batch.keepFolders")}
          </label>
        </div>
      {/if}
    </div>
  </details>
</section>
