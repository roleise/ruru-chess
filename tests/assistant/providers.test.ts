import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { START_FEN } from '../../src/core/chess.ts';
import { localIsoDate } from '../../src/core/otb.ts';
import { runAssistantTurn } from '../../src/server/assistant/agent.ts';
import { AssistantConfigStore } from '../../src/server/assistant/config.ts';
import { callLlmProvider, listLocalChatModels, type LlmCallOptions } from '../../src/server/assistant/providers.ts';
import { createToolRegistry, fitArguments, type AssistantServices } from '../../src/server/assistant/registry.ts';

// Every AI service has its own rules, and refuses a request that breaks them. The stand-ins below hold to the rules in
// the documentation of each service, so a request that they accept is one that the real service accepts.

type Json = Record<string, unknown>;
type Config = Parameters<AssistantConfigStore['update']>[0];
const dirs: string[] = [];

afterEach(() => {
  vi.unstubAllGlobals();
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

describe('Local model discovery', () => {
  it('lists unique chat IDs through the oMLX bridge and excludes embedding models', async () => {
    const fetch = vi.fn(async () => Response.json({ data: [
      { id: 'mlx-community--Qwen3.5-4B' }, { id: 'mlx-community--Qwen3-Embedding-0.6B' },
      { id: 'gemma-4' }, { id: 'gemma-4' }, { id: 'index', type: 'embedding' }, {},
    ] }));
    vi.stubGlobal('fetch', fetch);
    expect(await listLocalChatModels('http://127.0.0.1:29175/v1/')).toEqual({
      ok: true, models: ['gemma-4', 'mlx-community--Qwen3.5-4B'],
    });
    expect(fetch).toHaveBeenCalledWith('http://127.0.0.1:29175/v1/models', expect.objectContaining({ redirect: 'error' }));
    expect((await listLocalChatModels('https://example.com')).ok).toBe(false);
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});

const services = {
  lib: { settings: { engines: [] }, list: () => [] },
  analysis: {},
  explorer: {},
  human: {},
  previews: new Map(),
} as unknown as AssistantServices;

/** One message to the Assistant, with a service that answers with `replies`, one after the other. */
async function ask(config: Config, replies: Json[], message = 'What is attacked here?', extra: Json = {}, use = services) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ruru-providers-'));
  dirs.push(dir);
  const store = new AssistantConfigStore(dir);
  store.update({ enabled: true, ...config });
  const sent: Array<{ url: string; body: Json }> = [];
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    sent.push({ url: String(url), body: JSON.parse(String(init.body)) as Json });
    return Response.json(replies[Math.min(sent.length, replies.length) - 1]);
  });
  const run = runAssistantTurn(store, use, { history: [], message, board: { fen: START_FEN }, lang: 'en', ...extra });
  return { sent, run };
}

const facts = { fen: START_FEN };
const names = (tools: unknown) => (tools as Array<{ name?: string; function?: { name: string } }>).map((t) => t.name ?? t.function!.name);

describe('requests as each AI service wants them', () => {
  it.each([['Qwen3.5-9B-OptiQ-4bit', true], ['Qwen3.5-4B-OptiQ-4bit', false]])('sets the thinking mode for %s on the local bridge', async (model, expected) => {
    const fetch = vi.fn(async () => Response.json({ choices: [{ message: { content: 'OK' } }] }));
    vi.stubGlobal('fetch', fetch);
    await callLlmProvider({ provider: 'lmstudio', model, baseUrl: 'http://127.0.0.1:29175', apiKey: '', messages: [{ role: 'user', content: 'Hello' }] });
    const init = (fetch.mock.calls[0] as unknown as [string, RequestInit])[1];
    expect(JSON.parse(String(init.body)).chat_template_kwargs.enable_thinking).toBe(expected);
  });
  it('Claude: no temperature, the same tools all the way, and its thinking back untouched', async () => {
    const thought = [
      { type: 'thinking', thinking: '', signature: 'signed-1' },
      { type: 'tool_use', id: 'toolu_1', name: 'get_position_facts', input: facts },
    ];
    const wrong = [{ type: 'thinking', thinking: '', signature: 'signed-2' }, { type: 'text', text: 'Play ⟨Qh5⟩.' }];
    const { sent, run } = await ask(
      { provider: 'anthropic', model: 'claude-sonnet-5-6', apiKey: 'dummy-anthropic-token' },
      [{ content: thought }, { content: wrong }, { content: [{ type: 'text', text: 'Play ⟨e4⟩.' }] }],
      'What is attacked here?',
      { history: [{ role: 'assistant', text: 'Hello' }, { role: 'user', text: 'Hi' }, { role: 'assistant', text: 'Yes?' }] },
    );
    const { reply } = await run;
    expect(reply.text).toBe('Play ⟨e4⟩.');

    expect(sent).toHaveLength(3);
    for (const { body } of sent) {
      expect(body).not.toHaveProperty('temperature');
      expect(body.max_tokens).toBeGreaterThan(8000);
      const messages = body.messages as Array<{ role: string }>;
      expect([messages[0].role, messages.at(-1)!.role]).toEqual(['user', 'user']);
      // thinking is bound to the tools and the instructions it was made with
      expect(body.tools).toEqual(sent[0].body.tools);
      expect(body.system).toEqual(sent[0].body.system);
    }
    expect(names(sent[0].body.tools)).toContain('scout_opponent_weaknesses');
    expect(names(sent[0].body.tools)).not.toContain('more_tools');
    const last = sent[2].body.messages as Array<{ role: string; content: unknown }>;
    expect(last.filter((m) => m.role === 'assistant').slice(-2).map((m) => m.content)).toEqual([thought, wrong]);
    expect(last.at(-3)!.content).toMatchObject([{ type: 'tool_result', tool_use_id: 'toolu_1' }]);
  });

  it('OpenAI: the Responses API, with its own items back untouched', async () => {
    const output = [
      { type: 'reasoning', id: 'rs_1', encrypted_content: 'sealed', summary: [] },
      { type: 'function_call', id: 'fc_1', call_id: 'call_1', name: 'get_position_facts', arguments: JSON.stringify(facts) },
    ];
    const { sent, run } = await ask({ provider: 'openai', model: 'gpt-6-luna', apiKey: 'dummy-openai-token' }, [
      { output },
      { output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'Nothing is attacked.' }] }] },
    ]);
    expect((await run).reply.text).toBe('Nothing is attacked.');

    expect(sent.map((s) => s.url)).toEqual(Array(2).fill('https://api.openai.com/v1/responses'));
    for (const { body } of sent) {
      expect(Object.keys(body).sort()).toEqual(['input', 'max_output_tokens', 'model', 'store', 'tools']);
      expect(body.store).toBe(false);
      expect((body.tools as Json[])[0]).toMatchObject({ type: 'function', strict: false, parameters: { type: 'object' } });
    }
    const input = sent[1].body.input as Json[];
    expect(input[0].role).toBe('developer');
    expect(input.slice(-3)).toMatchObject([...output, { type: 'function_call_output', call_id: 'call_1' }]);
    expect(typeof input.at(-1)!.output).toBe('string');
  });

  it('Ollama: its own address, the only one that can set a context where our tools fit', async () => {
    const { sent, run } = await ask({ provider: 'ollama', model: 'gemma4:12b', baseUrl: 'http://127.0.0.1:11434/v1' }, [
      { message: { content: '', tool_calls: [{ function: { name: 'get_position_facts', arguments: facts } }] }, done: true },
      { message: { content: 'Nothing is attacked.' }, done: true },
    ], 'Find my worst opening in my games, build a repertoire, plan a trip, start a tournament and make the board blue');
    expect((await run).reply.text).toBe('Nothing is attacked.');

    expect(sent.map((s) => s.url)).toEqual(Array(2).fill('http://127.0.0.1:11434/api/chat'));
    expect(sent[0].body).toMatchObject({ stream: false, options: { num_ctx: 16384 } });
    // what goes in must leave room for the answer: about four letters make a token
    expect(JSON.stringify(sent[0].body).length / 4).toBeLessThan(12_000);
    expect((sent[1].body.messages as Json[]).slice(-2)).toMatchObject([
      { role: 'assistant', tool_calls: [{ function: { name: 'get_position_facts', arguments: facts } }] },
      { role: 'tool', tool_name: 'get_position_facts' },
    ]);
  });

  it('Gemini: a call that has an id gets its result with the same id', async () => {
    const parts = [{ functionCall: { id: 'fn-7', name: 'get_position_facts', args: facts }, thoughtSignature: 'signed' }];
    const { sent, run } = await ask({ provider: 'gemini', model: 'gemini-3.5-flash-lite', apiKey: 'dummy-gemini-token' }, [
      { candidates: [{ content: { role: 'model', parts } }] },
      { candidates: [{ content: { role: 'model', parts: [{ text: 'Nothing is attacked.' }] } }] },
    ]);
    expect((await run).reply.text).toBe('Nothing is attacked.');
    const contents = sent[1].body.contents as Array<{ parts: Json[] }>;
    expect(contents.at(-2)!.parts).toEqual(parts);
    expect(contents.at(-1)!.parts).toMatchObject([{ functionResponse: { id: 'fn-7', name: 'get_position_facts' } }]);
  });
});

describe('one turn of the Assistant', () => {
  const local = { provider: 'lmstudio', model: 'local-model', baseUrl: 'http://127.0.0.1:1234/v1' } as const;
  const says = (content: string): Json => ({ choices: [{ message: { content } }] });
  const calls = (...list: Array<[string, Json]>): Json => ({
    choices: [{ message: { content: '', tool_calls: list.map(([name, args], i) => ({ id: `c${i}`, function: { name, arguments: JSON.stringify(args) } })) } }],
  });
  const facts1 = calls(['get_position_facts', facts]);

  it('gives the model a tool that the words of the message did not bring', async () => {
    const { sent, run } = await ask(local, [calls(['more_tools', { names: ['scout_opponent_weaknesses', 'no_such_tool'] }]), says('Who is it?')], 'Turn the page');
    const { reply } = await run;
    expect(reply.text).toBe('Who is it?');
    expect(reply.tools).toBeUndefined(); // not something the user has to see
    expect(names(sent[0].body.tools)).not.toContain('scout_opponent_weaknesses');
    expect(names(sent[0].body.tools)).toContain('more_tools');
    expect(names(sent[1].body.tools)).toContain('scout_opponent_weaknesses');
    expect((sent[1].body.messages as Json[]).at(-1)).toMatchObject({ role: 'tool', content: '{"added":["scout_opponent_weaknesses"]}' });
  });

  it('still has its eight steps after asking for tools, and says so when they were not enough', async () => {
    const { sent, run } = await ask(local, [calls(['more_tools', { names: ['scout_opponent_weaknesses'] }]), facts1]);
    const { reply } = await run;
    expect(sent).toHaveLength(9);
    expect(reply.tools).toHaveLength(8);
    expect(reply.text).toContain('continue');
  });

  it('does not go round for ever with a model that asks for tools that do not exist', async () => {
    const { sent, run } = await ask(local, [calls(['more_tools', { names: ['magic'] }])]);
    await expect(run).rejects.toThrow('δεν έδωσε απάντηση');
    expect(sent).toHaveLength(8);
  });

  it('asks once more when the model says nothing, and never answers "Done." when nothing was done', async () => {
    const again = await ask(local, [says(''), says('Here I am.')]);
    expect((await again.run).reply.text).toBe('Here I am.');
    const silent = await ask(local, [says('')]);
    await expect(silent.run).rejects.toThrow('δεν έδωσε απάντηση');
    expect(silent.sent).toHaveLength(2);
    const worked = await ask(local, [facts1, says('')]);
    expect((await worked.run).reply.text).toBe('Done.');
  });

  it('answers in the language of the message, and names the language of the app for bare moves', async () => {
    const { sent, run } = await ask(local, [says('Hola')], '¿Qué está atacado aquí?', { uiLanguage: 'Español' });
    await run;
    const system = String((sent[0].body.messages as Json[])[0].content);
    expect(system).toContain("in the language of the user's latest message");
    expect(system).toContain('reply in Español');
  });

  it('gets nothing in Greek with an English question, and the day it is', async () => {
    const { sent, run } = await ask({ provider: 'openrouter', model: 'm', apiKey: 'dummy-openrouter-token' }, [says('e4 is fine.')]);
    await run;
    expect(names(sent[0].body.tools).length).toBeGreaterThan(45); // every tool
    expect(JSON.stringify(sent[0].body)).not.toMatch(/\p{Script=Greek}/u);
    expect(String((sent[0].body.messages as Json[])[0].content)).toContain(` ${localIsoDate()}.`);
    // and a Greek question gets a Greek answer
    const greek = await ask(local, [says('Τίποτα.')], 'Τι απειλείται εδώ;');
    await greek.run;
    expect(String((greek.sent[0].body.messages as Json[])[0].content)).toContain('reply in Greek letters');
  });

  it('asks again when an English question got a Greek answer, unless Greek was asked for', async () => {
    const wrong = await ask(local, [says('Έχεις δύο βάσεις: Οι παρτίδες μου και reference.'), says('You have two databases: Οι παρτίδες μου and reference.')], 'show my databases');
    expect((await wrong.run).reply).toMatchObject({ text: 'You have two databases: Οι παρτίδες μου and reference.' });
    expect(String((wrong.sent[1].body.messages as Json[]).at(-1)!.content)).toContain('the user wrote "show my databases"');
    const right = await ask(local, [says('Τίποτα.')], 'What is attacked here? Say it in Greek');
    expect((await right.run).reply.text).toBe('Τίποτα.');
    expect(right.sent).toHaveLength(1);
  });

  it('sends a note back when it is in Greek and the question was not', async () => {
    const note = (text: string) => calls(['board_annotate', { comment: text }]);
    const { sent, run } = await ask(local, [note('Καλή κίνηση'), note('A good move'), says('Written.')], 'write a note on this move');
    const { reply } = await run;
    expect(reply.uiActions).toEqual([{ kind: 'set_comment', text: 'A good move', mode: 'replace' }]);
    expect(reply.tools).toMatchObject([{ name: 'board_annotate', ok: true }]);
    expect(String((sent[1].body.messages as Json[]).at(-1)!.content)).toContain('Nothing was done yet');
    // asked for in Greek, or by a Greek user, it stays
    for (const message of ['write a note in Greek', 'γράψε μια σημείωση']) {
      const wanted = await ask(local, [note('Καλή κίνηση'), says('Έτοιμο.')], message);
      expect((await wanted.run).reply.uiActions).toMatchObject([{ text: 'Καλή κίνηση' }]);
    }
  });

  it('tells the model which of its arguments do not exist', async () => {
    const { sent, run } = await ask(local, [calls(['get_position_facts', { ...facts, depth: 40 }]), says('Nothing.')]);
    await run;
    const result = String((sent[1].body.messages as Json[]).at(-1)!.content);
    expect(JSON.parse(result).notUsed).toContain('no depth:');
  });

  it('remembers the list that the next message is about', async () => {
    const found = '{"search_games":{"games":[{"gameId":71},{"gameId":64},{"gameId":12}]}}';
    const history = [{ role: 'user', text: 'show my losses' }, { role: 'assistant', text: 'Here are three.', found }, { role: 'user', text: 'thanks' }, { role: 'assistant', text: 'You are welcome.' }];
    const { sent, run } = await ask(local, [says('Opened.')], 'open the third one', { history });
    expect((await run).reply.found).toBeUndefined();
    expect(String((sent[0].body.messages as Json[])[0].content)).toContain(found);

    const first = await ask(local, [calls(['lookup_opening', { query: 'Najdorf' }]), says('There are many.')], 'the Najdorf lines');
    expect((await first.run).reply.found).toContain('{"lookup_opening":{"matches":[{"eco":"B90"');
  });

  it('says whether the user plays in the open game', async () => {
    const lib = { settings: { engines: [], myGames: { lichess: 'HeroPlayer' } }, list: () => [{ id: 'm', kind: 'mygames' }], handle: () => ({ db: { search: () => [], rows: () => [] } }) };
    const told = async (white: string, black: string, use = { ...services, lib } as unknown as AssistantServices) => {
      const { sent, run } = await ask(local, [says('Here.')], 'open my last loss', { board: { fen: START_FEN, white, black } }, use);
      await run;
      return /The user (.+?) the open game\./.exec(String((sent[0].body.messages as Json[])[0].content))?.[1];
    };
    expect(await told('Someone', 'heroplayer')).toBe('plays Black in');
    expect(await told('Someone', 'Else')).toBe('is not one of the players of');
    expect(await told('Someone', 'Else', services)).toBeUndefined(); // no games of the user: nothing to say
  });

  it('waits when a free key reaches the limit of the minute, and then goes on with the same turn', async () => {
    const replies = [facts1, null, says('Nothing is attacked.')];
    const { run, sent } = await ask(local, [{}], undefined, {
      onProgress: (step: Json) => steps.push(step),
      callLlm: async (opts: LlmCallOptions) => {
        const reply = replies.shift();
        vi.stubGlobal('fetch', async () => (reply ? Response.json(reply) : Response.json({ error: { message: 'Quota exceeded. Please retry in 0.2s.' } }, { status: 429 })));
        return callLlmProvider(opts);
      },
    });
    const { reply } = await run;
    expect(sent).toHaveLength(0);
    expect(reply.text).toBe('Nothing is attacked.');
    expect(reply.tools).toHaveLength(1);
    expect(steps.filter((s) => s.tool === 'wait')).toMatchObject([{ step: 2, labelEn: 'Waiting for the AI', summary: '1 s', status: 'running' }]);
  });

  it('waits for the second look at an answer too', async () => {
    const replies = [says('Άνοιξα την τελευταία σου παρτίδα.'), null, says('I opened your last game.')];
    const { run } = await ask(local, [], 'open my last game', {
      callLlm: async (opts: LlmCallOptions) => {
        const reply = replies.shift();
        vi.stubGlobal('fetch', async () => (reply ? Response.json(reply) : Response.json({ error: { message: 'Quota exceeded. Please retry in 0.2s.' } }, { status: 429 })));
        return callLlmProvider(opts);
      },
    });
    expect((await run).reply.text).toBe('I opened your last game.');
  });

  it('says beside Greek names that the answer is in the language of the question', async () => {
    const lib = { settings: { engines: [] }, list: () => [{ id: 'm', name: 'Οι παρτίδες μου', file: 'none.kbdb', kind: 'mygames', games: 3 }] };
    const told = async (message: string) => {
      const { sent, run } = await ask(local, [calls(['list_databases', {}]), says('ok')], message, {}, { ...services, lib } as unknown as AssistantServices);
      await run;
      return JSON.parse(String((sent[1].body.messages as Json[]).at(-1)!.content)).language;
    };
    expect(await told('show my databases')).toContain('not in Greek');
    expect(await told('show my databases, in Greek')).toBeUndefined();
    expect(await told('δείξε μου τις βάσεις μου')).toBeUndefined();
  });
  const steps: Json[] = [];
});

describe('a game against a bot on the screen', () => {
  it('is what the chat is about, without the tools that write in a game', async () => {
    const turn = async (board: object) => {
      const { sent, run } = await ask({ provider: 'anthropic', model: 'm', apiKey: 'dummy-anthropic-token' }, [{ content: [{ type: 'text', text: 'You are fine.' }] }], 'How am I doing?', { board });
      await run;
      return { system: JSON.stringify(sent[0].body.system ?? sent[0].body.messages), tools: names(sent[0].body.tools) };
    };
    const board = { fen: START_FEN, white: 'Player', black: 'Owlet', ply: 0, totalPlies: 0 };
    const game = await turn({ ...board, playing: 'white' });
    const open = await turn(board);
    expect(game.system).toContain('goes on right now: the user plays White');
    expect((await turn({ ...board, playing: 'black', result: '0-1' })).system).toContain('it is over: the user played Black');
    expect(open.system).not.toContain('against a bot');
    expect(open.tools.filter((name) => !game.tools.includes(name)).sort()).toEqual(['board_annotate', 'board_edit_game', 'save_active_game']);
    expect(game.tools).toContain('board_draw_shapes');
  });
});

describe('what the user reads when the service refuses', () => {
  const refused = async (status: number, body: unknown, config: Config = { provider: 'openrouter', model: 'm', apiKey: 'dummy-openrouter-token' }) => {
    const { run, sent } = await ask(config, [{}]);
    await run.catch(() => undefined);
    vi.stubGlobal('fetch', async () => {
      if (!status) throw new TypeError('fetch failed');
      return new Response(typeof body === 'string' ? body : JSON.stringify(body), { status });
    });
    expect(sent.length).toBeGreaterThan(0);
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ruru-providers-'));
    dirs.push(dir);
    const store = new AssistantConfigStore(dir);
    store.update({ enabled: true, ...config });
    return runAssistantTurn(store, services, { history: [], message: 'What is attacked here?', board: { fen: START_FEN }, lang: 'en' }).then(
      () => 'no error',
      (e: Error) => e.message,
    );
  };

  it('says what to do about it, in words that the page can translate', async () => {
    const en = JSON.parse(fs.readFileSync('src/web/locales/server/en.json', 'utf8')) as Record<string, string>;
    const cases: Array<[number, unknown, string]> = [
      [401, { error: { message: 'invalid x-api-key' } }, 'κλειδί'],
      [400, { error: { message: 'API key not valid. Please pass a valid API key.' } }, 'κλειδί'],
      [400, { error: { message: 'Your credit balance is too low' } }, 'υπόλοιπο'],
      [404, { error: { message: 'model: claude-sonnet-4-5' } }, 'μοντέλο'],
      [429, { error: { message: 'Requests per day limit exceeded on Free Tier. Please retry in 21.5s.' } }, 'αύριο'],
      [200, '<html>Welcome to the hotel WiFi</html>', 'επικοινωνίας'],
    ];
    for (const [status, body, word] of cases) {
      const text = await refused(status, body);
      expect(text, `${status}`).toContain(word);
      expect(en[text] ?? en[text.replace(/HTTP \d+/, 'HTTP {0}')], text).toBeTruthy();
    }
  });

  it('never shows the key', async () => {
    const text = await refused(400, { error: { message: 'bad request for dummy-openrouter-token' } });
    expect(text).toBe('HTTP 400: bad request for ***');
  });
});

describe('the values that a model gives to a tool', () => {
  const registry = createToolRegistry(services);
  const fit = (tool: string, args: Json) => fitArguments(registry.get(tool)!.schema, args);

  it('"Black", "Round Robin" or "new board" are the words of the schema, at any depth', () => {
    expect(fit('build_repertoire_preview', { side: 'Black', style: 'AGGRESSIVE', elo: '1500' })).toEqual({ side: 'black', style: 'aggressive', elo: 1500 });
    expect(fit('create_private_tournament', { format: 'Round Robin' })).toEqual({ format: 'round-robin' });
    expect(fit('open_app_section', { section: 'New board' })).toEqual({ section: 'new_board' });
    expect(fit('board_edit_game', { treeOp: 'make mainline', pieces: { white: ['Ke1'], black: ['Ke8'], turn: 'Black' } })).toEqual({
      treeOp: 'make_mainline',
      pieces: { white: ['Ke1'], black: ['Ke8'], turn: 'black' },
    });
    expect(fit('board_draw_shapes', { squares: [{ square: 'e4', color: 'Red' }] })).toEqual({ squares: [{ square: 'e4', color: 'red' }] });
  });

  it('a word that is not there is refused, never taken for White; an empty one is no value', () => {
    expect(() => fit('start_bot_game', { color: 'purple' })).toThrow('color must be one of: white, black, random');
    expect(() => fit('find_gm_specialists', { side: ['black'] })).toThrow('side must be one of: white, black');
    expect(fit('start_bot_game', { color: '', blindfold: null })).toEqual({ blindfold: null });
    // a theme of the whole app in the place of the board: the tool knows what to do
    expect(fit('change_app_settings', { boardTheme: 'dark' })).toEqual({ boardTheme: 'dark' });
  });
});
