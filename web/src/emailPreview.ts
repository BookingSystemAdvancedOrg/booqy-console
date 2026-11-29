/**
 * An email shown in a preview iframe (srcDoc). An iframe is its own document,
 * so the app's pointer rule does not reach into it: without this line the
 * pointer is a hand over the links and an I-beam over the text (owner
 * 2026-11-29: the pointer never changes).
 */
export const PREVIEW_POINTER_STYLE = "<style>*,*::before,*::after{cursor:default!important}</style>";

export function emailPreviewDoc(html: string): string {
  return PREVIEW_POINTER_STYLE + html;
}
