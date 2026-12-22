import { intlLocale, type AppLang } from '../../core/lang.ts';

/** Οι αγγλικές και ελληνικές μορφές παραμένουν όπως πριν. */
const chatLocale = (lang: AppLang) => lang === 'en' ? 'en-GB' : intlLocale(lang);

export const chatTime = (at: number, lang: AppLang): string =>
  new Date(at).toLocaleTimeString(chatLocale(lang), { hour: '2-digit', minute: '2-digit' });

export const chatDay = (at: number, lang: AppLang): string =>
  new Date(at).toLocaleDateString(chatLocale(lang), { day: 'numeric', month: 'short', year: new Date(at).getFullYear() === new Date().getFullYear() ? undefined : 'numeric' });
