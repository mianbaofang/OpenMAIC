import type { SafeXmlNode } from '../parser/XmlParser';
import type { RenderContext } from './RenderContext';
/** Preserve an explicit DrawingML two-color mapping in a portable image. */
export declare function applyDuotoneToDataUrl(src: string, duotone: SafeXmlNode, ctx: RenderContext): string;
