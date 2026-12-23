// The settings shared by the single-image and the batch view. The pipeline
// is derived from these settings.
import type { Naming, Pipeline } from "./api/client";
import { checkPattern } from "./naming";
import {
  buildPipeline,
  defaultSettings,
  supportedOutputFormat,
  suggestResizeValue,
  type ResizeMode,
  type Settings,
  type Size,
} from "./pipeline";

export class Editor {
  settings = $state<Settings>({ ...defaultSettings });
  pattern = $state("{name}");
  keepFolders = $state(true);
  /** Size of the previewed source image, once known; drives resize suggestions. */
  source = $state<Size | null>(null);

  pipeline = $derived<Pipeline>(buildPipeline(this.settings));
  naming = $derived<Naming>({ pattern: this.pattern, keepFolders: this.keepFolders });
  /** The first problem of the name pattern, or null. */
  patternProblem = $derived(checkPattern(this.pattern));

  /** Keeps the controlled format select valid as server capabilities arrive. */
  setOutputFormats(formats: readonly string[] | null): void {
    this.settings.format = supportedOutputFormat(this.settings.format, formats);
  }

  /** Switches the resize mode and suggests a value that fits the mode. */
  setResize(mode: ResizeMode): void {
    this.settings.resize = mode;
    if (mode !== "none") {
      this.settings.resizeValue = suggestResizeValue(mode, this.source);
    }
  }
}
