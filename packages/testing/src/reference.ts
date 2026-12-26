/**
 * Whether this machine is of the kind the references from Remotion were recorded on (macOS on
 * Apple silicon). Glyph rasterisation, floating point in audio decoding and the system FFmpeg
 * differ elsewhere by more than the thresholds, on the published package's side as much as on
 * ours, so comparisons that depend on them only run here (D-098). Everything else, determinism,
 * colour, media timing and the text-free stills included, runs on every platform.
 */
export const ON_REFERENCE_PLATFORM = process.platform === "darwin" && process.arch === "arm64";
