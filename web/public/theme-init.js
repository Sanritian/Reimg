(() => {
  let stored = null;
  try {
    stored = localStorage.getItem("reimg.theme");
  } catch {
    // Storage may be unavailable; fall back to the system setting.
  }
  const dark =
    stored === "dark" ||
    (stored !== "light" && window.matchMedia("(prefers-color-scheme: dark)").matches);
  document.documentElement.dataset.theme = dark ? "dark" : "light";
})();
