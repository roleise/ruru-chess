import labels from './mcp-messages.json' with { type: 'json' };
import variants from './tool-locales.json' with { type: 'json' };
import { descriptions } from './tool-descriptions.ts';

type Translation = { de: string; en: string; el: string };
const messages: Record<string, Translation> = labels;
const tools: Record<string, Translation> = variants;
const lang = (value: string) => value === 'el' || value === 'de' ? value : 'en';

export function toolLabel(name: string, language: string) {
  return tools[name]?.[lang(language)] ?? descriptions[name] ?? name;
}

export function mcpText(text: string, language: string): string {
  const locale = lang(language);
  const label = messages[text];
  if (label) return label[locale];
  const prefix = Object.keys(messages).find(key => key.endsWith(' ') && text.startsWith(key));
  if (prefix) return messages[prefix][locale] + text.slice(prefix.length);
  const illegal = text.match(/^Illegal move "([^"]+)"\. Call get_position for the legal moves\.$/);
  if (illegal) return messages['Illegal move "{0}". Call get_position for the legal moves.'][locale].replace('{0}', illegal[1]);
  return text;
}

export function mcpInputError(text: string, language: string) {
  if (text.startsWith('{')) {
    const data = JSON.parse(text);
    if (typeof data.error === 'string') data.error = mcpText(data.error, language);
    return JSON.stringify(data);
  }
  return mcpText(text, language);
}
