/** The page of the app, on its way to a window. */
import { normalizeLang } from '../core/lang.ts';
import { isDarkUiTheme, isPatternTheme, themeOf } from '../core/uiThemes.ts';

/** What every window asks for before it can show anything. */
const FIRST = ['/api/settings', '/api/library'];

/**
 * The page in the language and the colours of the user from its first moment (a window with a dark theme is never
 * white), with its first questions already on their way while the program of the page is being read.
 */
export function dressPage(html: string, settings: { language?: string; ui?: unknown }): string {
  const theme = themeOf(settings.ui as Record<string, unknown> | undefined);
  const attrs = [`lang="${normalizeLang(settings.language)}"`, `data-theme="${theme}"`, `data-scheme="${isDarkUiTheme(theme) ? 'dark' : 'light'}"`, ...(isPatternTheme(theme) ? ['data-patterned="1"'] : [])];
  const links = FIRST.map((url) => `<link rel="preload" href="${url}" as="fetch" crossorigin="anonymous" />`);
  return html.replace(/<html[^>]*>/, `<html ${attrs.join(' ')}>`).replace('</head>', `${links.join('')}</head>`);
}
