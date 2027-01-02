import { describe, expect, it } from 'vitest';
import { createToolRegistry, type AssistantServices } from '../../src/server/assistant/registry.ts';
import { selectToolsForTurn } from '../../src/server/assistant/routing.ts';
import { ENGLISH_PROMPTS } from './englishPrompts.ts';

const registry = createToolRegistry({ lib: { settings: { engines: [] }, list: () => [] }, previews: new Map() } as unknown as AssistantServices);

describe('the Ruru Assistant and what people write in English', () => {
  it('names only tools that exist, and leaves no tool without an example', () => {
    const named = new Set(ENGLISH_PROMPTS.flatMap((p) => p.need.flat()));
    expect([...named].filter((name) => !registry.has(name))).toEqual([]);
    expect([...registry.keys()].filter((name) => !named.has(name))).toEqual([]);
  });

  it('gives a model on this computer the right tool at once, and fits in its small context', () => {
    const missed: string[] = [];
    let count = 0;
    let most = 0;
    for (const { need, before = [], texts } of ENGLISH_PROMPTS) {
      const history = before.map((text, i) => ({ role: (before.length - i) % 2 ? ('assistant' as const) : ('user' as const), text }));
      for (const text of texts) {
        count++;
        const tools = selectToolsForTurn(text, history, registry).map((t) => t.schema);
        const names = tools.map((t) => t.name);
        if (!need.every((some) => some.some((name) => names.includes(name)))) missed.push(text);
        most = Math.max(most, JSON.stringify(tools).length);
      }
    }
    expect(count).toBeGreaterThan(900);
    // (an online model has every tool, and one on this computer can still ask for the missing one: `moreTools`)
    expect(missed.length, missed.join('\n')).toBeLessThan(count * 0.01);
    expect(most).toBeLessThan(30_000);
  });
});
