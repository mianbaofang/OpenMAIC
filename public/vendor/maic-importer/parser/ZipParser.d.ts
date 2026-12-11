/**
 * PPTX zip archive parser.
 * Extracts and categorizes all files from a .pptx (which is a zip archive).
 */
export interface PptxFiles {
    contentTypes: string;
    presentation: string;
    presentationRels: string;
    slides: Map<string, string>;
    slideRels: Map<string, string>;
    slideLayouts: Map<string, string>;
    slideLayoutRels: Map<string, string>;
    slideMasters: Map<string, string>;
    slideMasterRels: Map<string, string>;
    themes: Map<string, string>;
    media: Map<string, Uint8Array>;
    tableStyles?: string;
    chartRels?: Map<string, string>;
    charts: Map<string, string>;
    chartStyles: Map<string, string>;
    chartColors: Map<string, string>;
    diagramDrawings: Map<string, string>;
    notesSlides: Map<string, string>;
    embeddings: Map<string, Uint8Array>;
}
export interface ZipParseLimits {
    /** Maximum number of non-directory entries in the zip archive. */
    maxEntries?: number;
    /** Maximum uncompressed size for any single entry (bytes). */
    maxEntryUncompressedBytes?: number;
    /** Maximum total uncompressed size across all entries (bytes). */
    maxTotalUncompressedBytes?: number;
    /** Maximum uncompressed size across media entries under `ppt/media/` (bytes). */
    maxMediaBytes?: number;
    /**
     * Maximum uncompressed-to-compressed size ratio for any single entry.
     *
     * Text parts only: `ppt/media/` and `ppt/embeddings/` are exempt, because a
     * ratio cannot tell legitimate content from a bomb there. See
     * {@link DEFAULT_ZIP_PARSE_LIMITS}.
     */
    maxCompressionRatio?: number;
    /** Maximum concurrent zip entry reads during parsing. */
    maxConcurrency?: number;
}
/**
 * Limits applied when the caller does not supply one.
 *
 * Every field used to be optional and no caller passed any, so a call with no
 * limits — which is what both import paths do — ran with all of these bounds
 * disabled. Defaulting per field, rather than defaulting the whole options
 * object, stops a caller who overrides one bound from silently dropping the
 * rest. Pass `Number.POSITIVE_INFINITY` for a bound to switch that one off. A
 * supplied value that is neither finite nor `Infinity` is rejected rather than
 * accepted: `Number(process.env.MAX_ENTRIES)` yielding `NaN` would otherwise
 * compare false against every bound and disable them silently.
 *
 * The sizes are sized against real decks rather than against the worst case: a
 * large deck with embedded video legitimately holds hundreds of megabytes, so
 * these are a backstop for archives that are not decks at all.
 *
 * `maxCompressionRatio` applies to text parts only, because a ratio cannot
 * separate legitimate content from a bomb in binary parts. Uncompressed bitmaps
 * and silent PCM are ordinary deck content and sit at the top of DEFLATE's
 * range — a solid-colour 24-bit BMP measures ~1027:1 and a silent stereo PCM
 * track ~1016:1, and even a 1920x1080 white screenshot with a grid and captions
 * measures ~297:1 — so any threshold below DEFLATE's ceiling rejects real
 * decks. Those parts are bounded by `maxEntryUncompressedBytes` and
 * `maxMediaBytes` instead, which for an honest archive are checked before
 * anything is inflated. Text parts have no such problem: real decks peak around
 * 19:1, so 200 leaves ample headroom.
 *
 * Every bound here except {@link ZipParseLimits.maxEntries} is checked against
 * the sizes the archive declares about itself, which an archive is free to
 * understate. A central directory that declares small and inflates large
 * therefore passes all of them, and the only thing that stops it is JSZip's own
 * `uncompressed data size mismatch` — thrown after that entry has already been
 * inflated, so the allocation happens either way, and the failure arrives as a
 * JSZip error rather than a limit error. The media branch re-measures what it
 * read, which catches that case for media after the fact; text entries are
 * never re-measured. Bounding the allocation itself needs a byte-budgeted
 * inflate inside the read path, which is a larger change than activating the
 * bounds that already existed here.
 */
export declare const DEFAULT_ZIP_PARSE_LIMITS: Readonly<{
    maxEntries: number;
    maxEntryUncompressedBytes: number;
    maxTotalUncompressedBytes: number;
    maxMediaBytes: number;
    maxCompressionRatio: number;
    maxConcurrency: number;
}>;
/**
 * Parse a .pptx file buffer and extract all relevant files, categorized by type.
 */
export declare function parseZip(buffer: ArrayBuffer, limits?: ZipParseLimits): Promise<PptxFiles>;
