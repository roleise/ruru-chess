import { mcpText } from '../../private-mcp/mcp/mcp-localization.ts';
import fs from 'node:fs';
import { guideTopics } from '../core/guideTopics.ts';
import { normalizeLang, type AppLang } from '../core/lang.ts';

function dictionary(language: AppLang) {
  const lang = normalizeLang(language, 'en');
  const translations: Record<string, string> = {};
  if (lang !== 'el' && lang !== 'en') {
    for (const prefix of ['', 'private/']) {
      const file = new URL(`../web/locales/${prefix}${lang}.json`, import.meta.url);
      if (fs.existsSync(file)) Object.assign(translations, JSON.parse(fs.readFileSync(file, 'utf8')));
    }
  }
  return (el: string, en: string) => lang === 'el' ? el : translations[en] || en;
}

export function readGuide(language: AppLang, article: string, part = 1) {
  const topics = guideTopics(dictionary(language));
  const topic = topics.find(x => x.id === article);
  if (!topic) throw new Error(mcpText('Unknown Ruru help article. Available: ' + topics.map(x => x.id).join(', '), language));
  const sections = topic.steps.map(s => ({ title: s.title(), text: s.text() }));
  const pages: string[] = [];
  let page = '';
  for (const section of sections) {
    const text = section.title + '\n' + section.text;
    if (page && page.length + text.length > 3600) {
      pages.push(page);
      page = '';
    }
    page += (page ? '\n\n' : '') + text;
  }
  if (page) pages.push(page);
  if (!Number.isInteger(part) || part < 1 || part > pages.length) throw new Error(mcpText('Invalid help part', language));
  return {
    article, title: sections[0].title, text: pages[part - 1], platform: process.platform,
    ...(part < pages.length ? { nextPart: part + 1 } : {}),
  };
}
