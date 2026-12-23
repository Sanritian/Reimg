<script lang="ts">
  import { t } from "../i18n/i18n.svelte";

  let {
    before,
    after = "",
    afterFormat = "",
    working = false,
    onbeforesize,
  }: {
    before: string;
    after?: string;
    afterFormat?: string;
    working?: boolean;
    onbeforesize?: (w: number, h: number) => void;
  } = $props();

  let position = $state(50);
  let frame: HTMLDivElement | undefined = $state();
  let beforeBroken = $state(false);
  let afterBroken = $state(false);
  let ratio = $state("4 / 3");

  // CSSOM changes are allowed by the CSP; inline style attributes are not.
  $effect(() => {
    frame?.style.setProperty("--pos", `${position}%`);
    frame?.style.setProperty("aspect-ratio", ratio);
  });
  $effect(() => {
    void before;
    beforeBroken = false;
  });
  $effect(() => {
    void after;
    afterBroken = false;
  });

  function loadedBefore(e: Event) {
    const img = e.currentTarget as HTMLImageElement;
    if (img.naturalWidth > 0) {
      ratio = `${img.naturalWidth} / ${img.naturalHeight}`;
      onbeforesize?.(img.naturalWidth, img.naturalHeight);
    }
  }
</script>

<div
  bind:this={frame}
  class="compare photo-bed border-line relative max-h-[36vh] w-full overflow-hidden border"
>
  {#if beforeBroken}
    <p class="muted absolute inset-0 flex items-center justify-center p-6 text-center text-sm">
      {t("compare.noPreview")}
    </p>
  {:else}
    <img
      src={before}
      alt={t("compare.before")}
      class="absolute inset-0 size-full object-contain"
      onload={loadedBefore}
      onerror={() => (beforeBroken = true)}
    />
  {/if}

  {#if after}
    <div class="compare-after absolute inset-0">
      {#if afterFormat === "pdf"}
        <p class="absolute inset-0 flex items-center justify-center text-sm font-medium">
          {t("compare.pdf")}
        </p>
      {:else if afterBroken}
        <p class="muted absolute inset-0 flex items-center justify-center p-6 text-center text-sm">
          {t("compare.noPreview")}
        </p>
      {:else}
        {#key after}
          <img
            src={after}
            alt={t("compare.after")}
            class="absolute inset-0 size-full object-contain"
            onerror={() => (afterBroken = true)}
          />
        {/key}
      {/if}
    </div>
    <div class="compare-handle pointer-events-none absolute inset-y-0" aria-hidden="true">
      <div class="compare-handle-line h-full w-0.5"></div>
      <div
        class="compare-knob absolute top-1/2 left-1/2 flex size-10 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full bg-surface text-ink shadow-[0_2px_8px_rgba(61,74,92,0.18)]"
      >
        <svg
          viewBox="0 0 24 24"
          class="size-5"
          fill="none"
          stroke="currentColor"
          stroke-width="1.5"
        >
          <path stroke-linecap="round" stroke-linejoin="round" d="m9 6-6 6 6 6m6-12 6 6-6 6" />
        </svg>
      </div>
    </div>
    <input
      type="range"
      min="0"
      max="100"
      step="1"
      bind:value={position}
      aria-label={t("compare.label")}
      aria-valuetext={`${t("compare.before")} ${position} %, ${t("compare.after")} ${100 - position} %`}
      class="absolute inset-0 size-full cursor-ew-resize opacity-0"
    />
    <span class="compare-tag left-3">{t("compare.before")}</span>
    <span class="compare-tag right-3">{t("compare.after")}</span>
  {/if}

  {#if working}
    <div class="compare-working" role="status">
      <span class="size-2 animate-pulse rounded-full bg-sage"></span>
      {t("compare.working")}
    </div>
  {/if}
</div>

<style>
  .compare {
    --pos: 50%;
  }
  .compare img {
    transition: transform 400ms cubic-bezier(0.22, 1, 0.36, 1);
  }
  .compare:hover img {
    transform: scale(1.03);
  }
  .photo-bed {
    border-radius: 20px;
    background: var(--bed);
  }
  /* The result covers the right part, from the divider on. */
  .compare-after {
    clip-path: inset(0 0 0 var(--pos));
    background: var(--bed);
  }
  .compare-handle {
    left: var(--pos);
  }
  .compare-handle-line {
    box-shadow: 0 0 0 1px var(--line-strong);
  }
  .compare-knob {
    transition: transform 400ms cubic-bezier(0.22, 1, 0.36, 1);
  }
  .compare:has(input:focus-visible) .compare-knob {
    outline: 2px solid var(--focus);
    outline-offset: 3px;
  }
  .compare-tag {
    position: absolute;
    top: 12px;
    border: 1px solid var(--line);
    border-radius: 999px;
    padding: 5px 12px;
    background: color-mix(in srgb, var(--surface) 82%, transparent);
    color: var(--ink);
    font-size: 12px;
    font-weight: 500;
    line-height: 1.4;
    backdrop-filter: blur(8px);
  }
  .compare-working {
    position: absolute;
    bottom: 16px;
    left: 50%;
    display: inline-flex;
    align-items: center;
    gap: 8px;
    transform: translateX(-50%);
    border: 1px solid var(--line);
    border-radius: 999px;
    padding: 8px 16px;
    background: color-mix(in srgb, var(--surface) 86%, transparent);
    color: var(--ink);
    font-size: 13px;
    font-weight: 500;
    line-height: 1.4;
    white-space: nowrap;
    backdrop-filter: blur(8px);
  }
</style>
