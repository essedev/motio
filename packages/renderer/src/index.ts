export type { TimeModel } from "@motiojs/core/protocol";
export type { LayoutRect, TextBlock, TextLayout, TextOverlap } from "@motiojs/core/text-layout";
export {
	defaultBrowserCacheDir,
	type EnsureBrowserOptions,
	type EnsuredBrowser,
	ensureBrowser,
} from "./browser/ensure.js";
export {
	BEGIN_FRAME_FLAGS,
	CANVAS_MODES,
	type CanvasMode,
	type ChromiumOptions,
	chromeArgs,
	DETERMINISM_FLAGS,
	type OpenGlRenderer,
	RASTER_MODES,
	type RasterMode,
	resolveRasterMode,
} from "./browser/flags.js";
export { CHROME_ARCHIVE_SHA256, CHROME_VERSION, type ChromePlatform } from "./browser/pinned.js";
export type { BrowserLog, BrowserLogLocation, BrowserLogType } from "./browser-log.js";
export { type CancelSignal, type CancelSignalHandle, makeCancelSignal } from "./cancel.js";
export {
	type BeginFrameProbe,
	CAPTURE_METHODS,
	type CaptureMethod,
	type CaptureMethodOption,
	probeBeginFrame,
} from "./capture-method.js";
export {
	PRORES_PROFILES,
	type ProResProfile,
	VIDEO_CODEC_SPECS,
	VIDEO_CODECS,
	type VideoCodec,
	type VideoCodecSpec,
} from "./codecs.js";
export {
	type GetCompositionsOptions,
	getCompositions,
	type SelectCompositionOptions,
	selectComposition,
} from "./compositions.js";
export {
	isMotioError,
	MotioError,
	type MotioErrorCode,
	type MotioErrorContext,
	type SourceLocation,
} from "./errors.js";
export { type ExtractAudioOptions, extractAudio } from "./extract-audio.js";
export { type FfmpegInfo, MIN_FFMPEG_VERSION, probeFfmpeg } from "./ffmpeg.js";
export {
	type FfmpegExecutableOptions,
	type FfmpegPackage,
	type FfmpegSource,
	loadFfmpegPackage,
	type ResolvedFfmpeg,
	resolveFfmpeg,
} from "./ffmpeg-resolve.js";
export {
	type GetSilentPartsOptions,
	type GetSilentPartsResult,
	getSilentParts,
	type SilentPart,
} from "./get-silent-parts.js";
export {
	type GetVideoMetadataOptions,
	getVideoMetadata,
	type VideoMetadata,
	type VideoMetadataAudioCodec,
	type VideoMetadataCodec,
	type VideoMetadataColorSpace,
} from "./get-video-metadata.js";
export {
	type ChromeMode,
	type CloseBrowserOptions,
	type HeadlessBrowser,
	type OpenBrowserOptions,
	openBrowser,
} from "./open-browser.js";
export type {
	Codec,
	ColorSpace,
	FrameRange,
	LogLevel,
	PixelFormat,
	StillImageFormat,
	VideoImageFormat,
	X264Preset,
} from "./options.js";
export type { SlowFrame } from "./pool.js";
export {
	type ChunkContainer,
	type ChunkedRenderPlan,
	type ChunkedRenderPlanOptions,
	chunkContainer,
	planChunkedRender,
	type RenderAudioOptions,
	type RenderAudioResult,
	type RenderChunkOptions,
	type RenderChunkResult,
	renderAudio,
	renderChunk,
} from "./render-chunk.js";
export {
	type FrameAudio,
	type OnStartData,
	type RenderAssetInfo,
	type RenderedImageSequence,
	type RenderFramesOptions,
	type RenderFramesResult,
	renderFrames,
} from "./render-frames.js";
export {
	type RenderMediaOnProgress,
	type RenderMediaOptions,
	type RenderMediaProgress,
	type RenderMediaResult,
	renderMedia,
} from "./render-media.js";
export type { CanvasRegion } from "./render-page.js";
export { type RenderStillOptions, type RenderStillResult, renderStill } from "./render-still.js";
export type { BrowserSessionOptions, VideoConfig } from "./session.js";
export { type StitchFramesToVideoOptions, stitchFramesToVideo } from "./stitch-frames-to-video.js";
export type { PendingDelayRender, RenderWarning } from "./warnings.js";
