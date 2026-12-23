// Day and night mode. Defaults to the system setting; an explicit choice is
// kept in localStorage. The tiny /theme-init.js script applies the same
// choice before the first paint.
export type Theme = "light" | "dark";

const storageKey = "reimg.theme";
const media = window.matchMedia("(prefers-color-scheme: dark)");

function storedTheme(): Theme | null {
  try {
    const stored = localStorage.getItem(storageKey);
    if (stored === "light" || stored === "dark") {
      return stored;
    }
  } catch {
    // Storage may be unavailable.
  }
  return null;
}

function fromDom(): Theme | null {
  const value = document.documentElement.dataset.theme;
  return value === "light" || value === "dark" ? value : null;
}

function systemTheme(): Theme {
  return media.matches ? "dark" : "light";
}

function render(next: Theme): void {
  document.documentElement.dataset.theme = next;
}

let explicit = storedTheme() !== null;

export const theme = $state<{ current: Theme }>({
  current: storedTheme() ?? fromDom() ?? systemTheme(),
});

render(theme.current);

export function setTheme(next: Theme): void {
  explicit = true;
  theme.current = next;
  render(next);
  try {
    localStorage.setItem(storageKey, next);
  } catch {
    // Storage may be unavailable.
  }
}

export function toggleTheme(): void {
  setTheme(theme.current === "dark" ? "light" : "dark");
}

// Follow system changes until the user chooses a scheme explicitly.
media.addEventListener("change", (event) => {
  if (!explicit) {
    theme.current = event.matches ? "dark" : "light";
    render(theme.current);
  }
});
