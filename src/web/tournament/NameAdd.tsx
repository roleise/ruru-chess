/**
 * Adding names (class, new tournament): one name with Enter, or a pasted list, one name per line.
 * When `withRating` is enabled, also supports inline optional Elo and lines like "Nikos, 1850" or "Nikos 1850".
 */
import { useState } from 'react';
import { CircleAlert, Plus } from 'lucide-react';
import { cleanName, nameKey } from '../../core/tournament/names.ts';
import { L, Lv } from '../i18n.ts';

/** Longest name the server takes. */
export const MAX_NAME = 60;

export interface ParsedPlayerEntry {
  name: string;
  rating: string;
}

/**
 * Parse a single player line with optional trailing Elo rating:
 * supports "Nikos, 1850", "Nikos; 1850", "Nikos\t1850", "Nikos (1850)", "Nikos - 1850", or "Nikos 1850".
 * Trailing numbers below 100 (like "Player 2") remain part of the name instead of being treated as Elo.
 */
export function parsePlayerLine(raw: string): ParsedPlayerEntry | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  let namePart = trimmed;
  let rating = '';
  const m = /^(.+?)(?:\s*[\t,;:|]+\s*|\s+-\s+|\s*\(|\s+)(\d{3,4})\)?\s*$/.exec(trimmed);
  if (m) {
    const n = Number(m[2]);
    if (Number.isInteger(n) && n >= 100 && n <= 4000) {
      const candidate = cleanName(m[1]).slice(0, MAX_NAME);
      if (candidate) {
        namePart = candidate;
        rating = String(n);
      }
    }
  }
  const name = cleanName(namePart).slice(0, MAX_NAME);
  if (!name) return null;
  return { name, rating };
}

export function NameAdd({
  existing,
  onAdd,
  onAddWithRating,
  withRating,
  placeholder,
}: {
  existing: readonly string[];
  onAdd: (names: string[]) => void;
  onAddWithRating?: (items: ParsedPlayerEntry[]) => void;
  withRating?: boolean;
  placeholder?: string;
}) {
  const [text, setText] = useState('');
  const [elo, setElo] = useState('');
  const [paste, setPaste] = useState<string | null>(null);
  const [skipped, setSkipped] = useState<string[]>([]);
  const keys = new Set(existing.map(nameKey));

  const parsedSingle = withRating ? parsePlayerLine(text) : null;
  const name = withRating ? (parsedSingle?.name ?? '') : cleanName(text);
  const resolvedRating = withRating ? (elo.trim() || parsedSingle?.rating || '') : '';
  const badElo = withRating && resolvedRating !== '' && !(/^\d{1,4}$/.test(resolvedRating) && Number(resolvedRating) <= 4000);
  const dup = name === '' ? undefined : existing.find((x) => nameKey(x) === nameKey(name));

  const addOne = () => {
    if (!name || dup || badElo) return;
    if (withRating && onAddWithRating) {
      onAddWithRating([{ name, rating: resolvedRating }]);
    } else {
      onAdd([name]);
    }
    setText('');
    setElo('');
    setSkipped([]);
  };
  const addList = () => {
    const seen = new Set(keys);
    const addedItems: ParsedPlayerEntry[] = [];
    const left: string[] = [];
    for (const line of (paste ?? '').split(/\r?\n/)) {
      const entry = withRating ? parsePlayerLine(line) : (() => {
        const n = cleanName(line).slice(0, MAX_NAME);
        return n ? { name: n, rating: '' } : null;
      })();
      if (!entry) continue;
      if (seen.has(nameKey(entry.name))) left.push(entry.name);
      else {
        seen.add(nameKey(entry.name));
        addedItems.push(entry);
      }
    }
    if (addedItems.length) {
      if (withRating && onAddWithRating) onAddWithRating(addedItems);
      else onAdd(addedItems.map((x) => x.name));
    }
    setSkipped(left);
    setPaste(null);
  };

  return (
    <div className="tour-nameadd">
      <div className="tour-inrow">
        <input
          className={`kb-input${dup ? ' bad' : ''}`}
          value={text}
          maxLength={MAX_NAME + 8}
          placeholder={placeholder ?? (withRating ? L('Όνομα (π.χ. Νίκος ή Νίκος 1650)', 'Name (e.g. Nikos or Nikos 1650)') : L('Γράψε ένα όνομα και πάτα Enter', 'Type a name and press Enter'))}
          aria-invalid={dup ? true : undefined}
          aria-label={L('Όνομα', 'Name')}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              addOne();
            }
          }}
        />
        {withRating && (
          <input
            className={`kb-input tour-add-elo${badElo ? ' bad' : ''}`}
            inputMode="numeric"
            maxLength={4}
            value={elo}
            placeholder="Elo"
            aria-label="Elo"
            onChange={(e) => setElo(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                addOne();
              }
            }}
          />
        )}
        <button type="button" className="kb-btn" disabled={!name || Boolean(dup) || Boolean(badElo)} onClick={addOne}>
          <Plus aria-hidden />
          {L('Πρόσθεσε', 'Add')}
        </button>
      </div>
      {dup && (
        <span className="tour-ferr" role="alert">
          <CircleAlert size={14} aria-hidden />
          {Lv('Το «{name}» υπάρχει ήδη. Γράψε κάτι που τα ξεχωρίζει, π.χ. «{name} Κ.».', '“{name}” is already there. Write something that tells them apart, e.g. “{name} K.”.', { name: dup })}
        </span>
      )}
      {paste === null ? (
        <button type="button" className="kb-link tour-paste-link" onClick={() => setPaste('')}>
          {withRating
            ? L('Επικόλληση λίστας (ένας παίκτης ανά γραμμή, π.χ. Νίκος 1650)', 'Paste a list (one player per line, e.g. Nikos 1650)')
            : L('Επικόλληση λίστας (ένα όνομα σε κάθε γραμμή)', 'Paste a list (one name per line)')}
        </button>
      ) : (
        <div className="tour-paste">
          <textarea
            className="kb-input"
            rows={6}
            autoFocus
            value={paste}
            placeholder={withRating ? L('Νίκος 1850\nΜαρία, 1720\nΚώστας', 'Nikos 1850\nMaria, 1720\nKostas') : undefined}
            aria-label={L('Επικόλληση λίστας (ένα όνομα σε κάθε γραμμή)', 'Paste a list (one name per line)')}
            onChange={(e) => setPaste(e.target.value)}
          />
          <div className="tour-inrow">
            <button type="button" className="kb-btn" onClick={() => setPaste(null)}>
              {L('Ακύρωση', 'Cancel')}
            </button>
            <button type="button" className="kb-btn primary" disabled={!paste?.trim()} onClick={addList}>
              <Plus aria-hidden />
              {L('Πρόσθεσε τη λίστα', 'Add the list')}
            </button>
          </div>
        </div>
      )}
      {skipped.length > 0 && (
        <span className="tour-ferr warn" role="status">
          <CircleAlert size={14} aria-hidden />
          {Lv('Υπάρχουν ήδη και δεν μπήκαν: {names}', 'Already there, not added: {names}', { names: skipped.join(', ') })}
        </span>
      )}
    </div>
  );
}
