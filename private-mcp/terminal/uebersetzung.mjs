import { spawn } from 'node:child_process';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(new URL('./uebersetzung.py', import.meta.url));

export async function translate(command) {
  const match = command.match(/^(?:(?:übersetze|übersetzung)\s+(?:bitte\s+)?(?:(?:ins?|nach)\s+)?(deutsch(?:e|en)?|englisch(?:e|en)?|en-de|de-en)|(en-de|de-en))\s*:\s*([\s\S]+)$/i);
  if (!match) throw Error('Beispiel: „Übersetze ins Deutsche: White wins the exchange.“');
  const direction = /^(deutsch|en-de)/i.test(match[1] ?? match[2]) ? 'en-de' : 'de-en';
  const text = match[3].trim();
  if (text.length > 4200) throw Error('Bitte höchstens 4.200 Zeichen je Auftrag senden.');
  return new Promise((resolve, reject) => {
    const child = spawn('/opt/homebrew/bin/python3', ['-I', '-B', script], {
      env: { HOME: homedir(), LANG: 'de_DE.UTF-8', PATH: '/opt/homebrew/bin:/usr/bin:/bin' },
      stdio: ['pipe', 'pipe', 'inherit'], timeout: 240000
    });
    let output = '';
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', chunk => {
      output += chunk;
      if (output.length > 64000) child.kill();
    });
    child.on('error', reject);
    child.stdin.on('error', reject);
    child.on('close', code => {
      let result;
      try { result = JSON.parse(output); }
      catch { reject(Error('Lokale Übersetzung fehlgeschlagen.')); return; }
      if (code !== 0 || !result.text) reject(Error(result.error || 'Keine geprüfte Übersetzung.'));
      else resolve(result.text);
    });
    child.stdin.end(JSON.stringify({ text, direction }));
  });
}

