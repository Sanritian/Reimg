<script lang="ts">
  import { i18n, locales, setLocale, t, type Locale } from "../i18n/i18n.svelte";
  import { theme, toggleTheme } from "../theme.svelte";

  let { onhome }: { onhome: () => void } = $props();

  const themeLabel = $derived(t(theme.current === "dark" ? "theme.toLight" : "theme.toDark"));
</script>

<header
  class="mx-auto flex w-full max-w-[840px] items-center justify-between gap-4 px-6 pt-5 pb-3 sm:px-8 sm:pt-6"
>
  <button
    type="button"
    class="flex items-center gap-2.5 rounded-2xl text-ink transition-colors duration-300 hover:text-primary-hover"
    onclick={onhome}
  >
    <span class="brand-mark" aria-hidden="true">
      <svg
        viewBox="0 0 24 24"
        class="size-5"
        fill="none"
        stroke="currentColor"
        stroke-width="1.75"
        stroke-linecap="round"
        stroke-linejoin="round"
      >
        <rect width="18" height="18" x="3" y="3" rx="2" ry="2" fill="#faf9f7" fill-opacity="0.4" />
        <circle cx="9" cy="9" r="2" fill="currentColor" />
        <path d="m21 15-3.086-3.086a2 2 0 0 0-2.828 0L6 21" />
      </svg>
    </span>
    <span class="text-[20px] font-medium leading-none">Reimg</span>
  </button>

  <div class="flex items-center gap-2 sm:gap-3">
    <label class="flex items-center">
      <span class="sr-only">{t("lang.label")}</span>
      <select
        class="select-pill"
        value={i18n.locale}
        onchange={(e) => setLocale((e.currentTarget as HTMLSelectElement).value as Locale)}
      >
        {#each locales as l (l.id)}
          <option value={l.id}>{l.name}</option>
        {/each}
      </select>
    </label>

    <button
      type="button"
      class="pill-button size-9 p-0"
      aria-label={themeLabel}
      onclick={toggleTheme}
    >
      {#if theme.current === "dark"}
        <svg
          aria-hidden="true"
          viewBox="0 0 24 24"
          class="size-4"
          fill="none"
          stroke="currentColor"
          stroke-width="1.5"
        >
          <circle cx="12" cy="12" r="4" />
          <path
            stroke-linecap="round"
            d="M12 2v2m0 16v2M4.93 4.93l1.41 1.41m11.32 11.32 1.41 1.41M2 12h2m16 0h2M4.93 19.07l1.41-1.41m11.32-11.32 1.41-1.41"
          />
        </svg>
      {:else}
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
            d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8Z"
          />
        </svg>
      {/if}
    </button>
  </div>
</header>
