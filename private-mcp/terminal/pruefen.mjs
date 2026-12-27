import { execFileSync } from 'node:child_process';
import assert from 'node:assert/strict';
import { connect, needsApproval, requiresWrite, selectSession, toolNames } from './schach.mjs';
import { authorizeAction } from './freigabe.mjs';
import { createSession } from './dialog.mjs';
import { translate } from './uebersetzung.mjs';

const model = 'mlx-community--Qwen3.5-4B-OptiQ-4bit';
const endpoint = 'http://127.0.0.1:29175/v1';
const read = (file, args) => execFileSync(file, args, { encoding: 'utf8', timeout: 5000 }).trim();

async function checkService() {
  const agent = read('/bin/launchctl', ['print', 'gui/' + process.getuid() + '/com.local.ruruchess-chat']);
  assert.match(agent, /state = running/);
  const response = await fetch(endpoint + '/models', { signal: AbortSignal.timeout(10000) });
  assert(response.ok);
  assert((await response.json()).data.some(m => m.id === model));
  const result = await fetch(endpoint + '/chat/completions', {
    method: 'POST', signal: AbortSignal.timeout(90000), headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ model, temperature: 0, stream: false, max_tokens: 40,
      chat_template_kwargs: { enable_thinking: false },
      messages: [{ role: 'user', content: 'Antworte nur mit dem Wort Schach.' }] })
  });
  assert(result.ok);
  const answer = await result.json();
  assert.equal(answer.model, model);
  assert.match(answer.choices[0].message.content, /schach/i);
  console.log('Prüfdienst 29175 · LaunchAgent aktiv · Qwen3.5 4B antwortet');
}

async function checkProgram(program) {
  const client = await connect(program);
  try {
    assert.equal(toolNames.length, 63);
    for (const name of toolNames) {
      const tool = await client.resolveTool(name);
      assert.equal(tool.invokeVia === 'call_chess_write', requiresWrite(name));
      if (needsApproval(name)) await assert.rejects(client.invoke(name), /Freigabe/);
    }
    const protectedNames = toolNames.filter(needsApproval);
    assert.equal(protectedNames.length, 22);
    assert.equal(toolNames.filter(requiresWrite).length, 11);
    const search = await client.find('Welche Programme kann ich fürs Rechnen einsetzen?');
    assert.equal(search.matchMethod, 'semantic-hybrid');
    assert.equal(search.tools[0].name, 'list_engines');
    const session = selectSession(await client.sessions());
    const board = await client.position(session.id);
    const messages = [];
    const dialog = { print: text => messages.push(text), interactive: true };
    const handle = createSession(program, client, dialog);
    await handle('Werkzeug get_current_game');
    assert(messages.some(s => s.includes('Halbzüge')));
    if (board.mainlineLength) {
      const segment = await client.invoke('get_game_segment', { fromMove: 1, toMove: 1, unit: 'halfmove', analysis: true });
      assert(segment.engine && !segment.engineError);
      assert.equal(segment.moves[0].ply, 1);
    }
    const comment = await client.resolveTool('set_comment');
    let challenged = false;
    const rejected = await authorizeAction(client, comment, { sessionId: session.id,
      pathKey: board.currentPathKey, comment: 'Freigabeprüfung' }, {
      ...dialog, confirm: async (details, code) => {
        assert(details.includes(program) && details.includes('Freigabeprüfung'));
        assert.match(code, /^Freigabe [0-9a-f]{8}$/);
        challenged = true;
        return 'Nein';
      }
    }, () => { throw Error('Freigabeprüfung fehlgeschlagen.'); });
    assert(challenged && rejected === null);
    assert.equal((await client.position(session.id)).pgn, board.pgn);
    console.log(program + ' · 63 Werkzeuge · semantische Suche · ' + (board.mainlineLength ? 'Stockfish' : 'leeres Brett') +
      ' · 22 geschützte Aufrufe blockiert · Freigabe abgelehnt');
  } finally { client.close(); }
}

console.log('Mac-Start · ' + read('/usr/sbin/sysctl', ['-n', 'kern.boottime']));
let failed = false;
for (const [label, test] of [
  ['Prüfdienst', checkService], ['RuruChess', () => checkProgram('RuruChess')],
  ['ChessRoller', () => checkProgram('ChessRoller')],
  ['Übersetzung', async () => {
    assert.match(await translate('en-de: White wins the exchange after 26... Rxb3.'), /Qualität.*26\.\.\. Txb3/);
    assert.match(await translate('de-en: Der Springer ist gefesselt.'), /knight.*pin/i);
    console.log('Schachübersetzung · EN–DE und DE–EN geprüft');
  }]
]) {
  try { await test(); }
  catch (error) {
    failed = true;
    console.error(label + ' · ' + error.message);
  }
}
if (failed) process.exitCode = 1;

