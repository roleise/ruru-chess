/** Shared tactics trainer parts: board settings, screen shortcuts, theme badges, and result badges. */
import { forwardRef, useEffect, useLayoutEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import { CircleCheck, CircleX } from 'lucide-react';
import { intlLocale } from '../../core/lang.ts';
import { L, Lv, fmtNum, language } from '../i18n.ts';
import { useApp } from '../store.ts';
import { soundConfig } from '../sounds.ts';
import { dialogs } from '../components/ui/Dialog.tsx';
import { shortcutKey, type Command } from '../commands.ts';
import type { ThemeName } from './api.ts';
import { readTypedMove } from './logic.ts';
import '../components/typed-moves.css';

/** Board settings for puzzles (theme, pieces, animation, sounds). */
export function useBoardSettings() {
  const settings = useApp((s) => s.settings);
  const ui = (settings?.ui ?? {}) as Record<string, unknown>;
  const reduced = ui.reducedMotion === true || (typeof matchMedia !== 'undefined' && matchMedia('(prefers-reduced-motion: reduce)').matches);
  return {
    theme: settings?.boardTheme,
    pieceSet: settings?.pieceSet,
    coordinates: settings?.showCoordinates ?? true,
    animationMs: reduced ? 0 : Math.min(settings?.animationMs ?? 200, 260),
    oneClick: ui.oneClick !== false,
    sounds: soundConfig(ui).on,
    // -> at a branch: list of candidate moves (Settings, same as in the game window)
    variationDialog: ui.variationDialog !== false,
  };
}

/** Element where typing enters text or that handles its own keys. */
export function ownsKey(e: KeyboardEvent): boolean {
  const t = e.target as HTMLElement | null;
  if (!t) return false;
  if (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable) return true;
  // buttons and links: Enter / Space belong to them
  if ((e.key === 'Enter' || e.key === ' ') && (t.tagName === 'BUTTON' || t.tagName === 'A' || t.getAttribute('role') === 'checkbox' || t.getAttribute('role') === 'switch')) return true;
  return false;
}

/**
 * Keyboard shortcuts for a tactics screen while active: disabled when a dialog, palette,
 * menu, or tour is open, or inside text fields.
 */
export function useScreenKeys(active: boolean, handler: (e: KeyboardEvent) => boolean | void): void {
  const ref = useRef(handler);
  ref.current = handler;
  useEffect(() => {
    if (!active) return;
    const fn = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey) return;
      if (dialogs.topId() !== null || document.querySelector('.modal-backdrop, .context-menu')) return;
      if (ownsKey(e)) return;
      if (ref.current(e) === true) e.preventDefault();
    };
    window.addEventListener('keydown', fn);
    return () => window.removeEventListener('keydown', fn);
  }, [active]);
}

/** Commands of a sub-screen (added to the palette alongside the tab's commands). */
export type CommandsRef = { current: () => Command[] };

/** Theme name in the user's language. */
export const themeLabel = (t: ThemeName): string => L(t.el, t.en);

export function ThemeChips({ themes, max = 8 }: { themes: ThemeName[]; max?: number }) {
  if (!themes.length) return null;
  return (
    <div className="tx-chips" aria-label={L('Θέματα', 'Themes')}>
      {themes.slice(0, max).map((t) => (
        <span key={t.key} className="tag">
          {themeLabel(t)}
        </span>
      ))}
    </div>
  );
}

/** Correct / wrong: always with symbol and label, not color alone. */
export function Verdict({ ok, children }: { ok: boolean; children: ReactNode }) {
  const Icon = ok ? CircleCheck : CircleX;
  return (
    <div className={`tx-verdict ${ok ? 'is-ok' : 'is-bad'}`} role="status">
      <Icon className="ic" aria-hidden />
      <span>{children}</span>
    </div>
  );
}

/** Why a written move is not played. */
export const notPlayed = (m: { either: string[] } | null): string => (m ? `${L('Ποια από αυτές;', 'Which one?')} ${m.either.join(', ')}` : L('Δεν είναι νόμιμη κίνηση εδώ', 'Not a legal move here'));

/** Keys that do nothing in an empty box: they work for the board, as if the box were not there. */
const BOARD_KEYS = /^(Arrow(Left|Right|Up|Down)|Home|End|PageUp|PageDown|Delete|[1-9!?+=~/-])$/;

/**
 * Keyboard move entry (SAN, squares, Greek piece letters) with Enter. While the text is a legal move, `onPreview` gets
 * it (an arrow on the board). A move typed while the opponent is thinking is played as soon as it is the user's turn.
 */
export interface LineInput {
  /** Does what is written (moves, signs, a command); returns what is wrong with it, or null. */
  run: (text: string) => string | null;
  /** the commands for a word after a "/" */
  commands: (word: string) => Array<{ id: string; label: string; more: boolean }>;
  /** how many times the board has sent a "/" here */
  calls: number;
  /** nothing more to write */
  onDone: () => void;
}

export const MoveInput = forwardRef<
  HTMLInputElement,
  { fen: string; ready: boolean; disabled?: boolean; onMove: (uci: string) => void; onPreview?: (move: { from: number; to: number } | null) => void; resetKey: string; line?: LineInput }
>(function MoveInput({ fen, ready, disabled, onMove, onPreview, resetKey, line }, ref) {
  const [text, setText] = useState('');
  const [bad, setBad] = useState<string | null>(null);
  const [waiting, setWaiting] = useState<string | null>(null);
  const id = useId();
  useLayoutEffect(() => {
    setText('');
    setBad(null);
    setWaiting(null);
  }, [resetKey]);

  // a "/" of the board begins a command here (at once: the next key may come very soon)
  const calls = line?.calls ?? 0;
  useLayoutEffect(() => {
    if (!calls) return;
    setText('/');
    setBad(null);
  }, [calls]);

  /** the commands that fit the word after the "/"; `at`: the one that Enter takes */
  const [at, setAt] = useState(0);
  const word = line ? /(?:^|\s)\/(\S*)$/.exec(text)?.[1] : undefined;
  const list = word === undefined ? [] : line!.commands(word);
  const chosen = list[Math.min(at, list.length - 1)];
  const take = (c: { id: string; more: boolean }) => {
    const whole = `${text.slice(0, text.length - word!.length)}${c.id}`;
    setAt(0);
    if (c.more) setText(`${whole} `);
    else submit(whole);
  };

  // (of a line only its first move shows on the board)
  const first = line ? text.trim().replace(/^\/\s*/, '').split(/\s+/)[0] : text;
  const typed = useMemo(() => (first && ready ? readTypedMove(fen, first) : null), [fen, first, ready]);
  const legal = typed && 'uci' in typed ? typed : null;
  const preview = useRef(onPreview);
  preview.current = onPreview;
  useEffect(() => {
    if (!legal) return;
    preview.current?.({ from: legal.from, to: legal.to });
    return () => preview.current?.(null);
  }, [legal?.uci]); // eslint-disable-line react-hooks/exhaustive-deps

  const play = (t: string) => {
    if (line) {
      const wrong = line.run(t);
      setBad(wrong);
      if (wrong === null) line.onDone();
      else setText(t);
      return;
    }
    const m = readTypedMove(fen, t);
    if (m && 'uci' in m) {
      setBad(null);
      onMove(m.uci);
      return;
    }
    setText(t);
    setBad(notPlayed(m));
  };
  const submit = (t: string) => {
    setText('');
    if (!ready) setWaiting(t);
    else play(t);
  };
  useEffect(() => {
    if (!waiting || !ready) return;
    setWaiting(null);
    play(waiting);
  }, [ready, fen]); // eslint-disable-line react-hooks/exhaustive-deps

  // (a wrong move stays to be corrected, selected: the next letter starts a new one)
  useEffect(() => {
    if (bad !== null) (document.getElementById(id) as HTMLInputElement | null)?.select();
  }, [bad, id]);

  /** Hands an event of the empty box to the board. */
  const toBoard = (e: React.SyntheticEvent, copy: Event) => {
    e.stopPropagation();
    if (!document.body.dispatchEvent(copy)) e.preventDefault();
  };
  return (
    <form
      className="tx-type"
      onSubmit={(e) => {
        e.preventDefault();
        if (text.trim()) submit(text.trim());
      }}
    >
      <span className="tx-type-box">
        {list.length > 0 && (
          <div className="tx-cmds" role="listbox" id={`${id}-cmds`} aria-label={L('Εντολές', 'Commands')}>
            {list.map((c) => (
              <button
                key={c.id}
                type="button"
                role="option"
                tabIndex={-1}
                id={`${id}-${c.id}`}
                aria-selected={c === chosen}
                className={c === chosen ? 'on' : ''}
                // (the box keeps the focus)
                onPointerDown={(e) => e.preventDefault()}
                onClick={() => take(c)}
              >
                <kbd>/{c.id[0]}</kbd> {c.label}
              </button>
            ))}
          </div>
        )}
        <input
          id={id}
          ref={ref}
          className="input input-sm"
          value={text}
          disabled={disabled}
          aria-label={L('Πληκτρολόγηση κίνησης', 'Type a move')}
          autoComplete="off"
          autoCapitalize="off"
          autoCorrect="off"
          spellCheck={false}
          placeholder={
            waiting
              ? ''
              : line
                ? L('Γράψε κινήσεις (π.χ. Nf3! d5) και Enter, ή / για εντολές', 'Type moves (e.g. Nf3! d5) and Enter, or / for commands')
                : L('Γράψε κίνηση (π.χ. Bxh7+ ή e2e4) και Enter', 'Type a move (e.g. Bxh7+ or e2e4) and Enter')
          }
          {...(line ? { role: 'combobox', 'aria-autocomplete': 'list', 'aria-expanded': list.length > 0, 'aria-controls': `${id}-cmds`, 'aria-activedescendant': chosen ? `${id}-${chosen.id}` : undefined } : {})}
          aria-invalid={bad !== null || undefined}
          aria-describedby={bad !== null ? `${id}-err` : undefined}
          onChange={(e) => {
            setText(e.target.value);
            setAt(0);
            setBad(null);
            setWaiting(null);
          }}
          onKeyDown={(e) => {
            if (e.key === 'Escape') {
              e.preventDefault();
              e.stopPropagation();
              setText('');
              setBad(null);
              setWaiting(null);
              e.currentTarget.blur();
              line?.onDone();
              return;
            }
            if (chosen && !e.nativeEvent.isComposing) {
              const step = e.key === 'ArrowDown' ? 1 : e.key === 'ArrowUp' ? list.length - 1 : 0;
              if (step) setAt((list.indexOf(chosen) + step) % list.length);
              else if (e.key === 'Enter' || (e.key === 'Tab' && !e.shiftKey)) take(chosen);
              else return;
              e.preventDefault();
              return;
            }
            if (text || e.nativeEvent.isComposing) return;
            const ctrl = e.ctrlKey || e.metaKey;
            if (ctrl ? !/^([zys]|Arrow(Up|Down))$/.test(shortcutKey(e)) : e.altKey || !BOARD_KEYS.test(e.key)) return;
            const { key, code, ctrlKey, metaKey, shiftKey, altKey, repeat } = e;
            toBoard(e, new KeyboardEvent('keydown', { key, code, ctrlKey, metaKey, shiftKey, altKey, repeat, bubbles: true, cancelable: true }));
          }}
          onPaste={(e) => {
            // a whole game or a position is for the board
            const pasted = e.clipboardData.getData('text/plain');
            if (text || pasted.trim().length < 12) return;
            const data = new DataTransfer();
            data.setData('text/plain', pasted);
            e.preventDefault();
            toBoard(e, new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
          }}
        />
        {waiting ? (
          <span className="tx-type-now is-waiting">{Lv('{move}: περιμένει τη σειρά σου', '{move}: waits for your turn', { move: waiting })}</span>
        ) : (
          legal &&
          !(line && /\s\S/.test(text)) && (
            <span className="tx-type-now" aria-hidden>
              {legal.san} <kbd>Enter</kbd>
            </span>
          )
        )}
      </span>
      {bad !== null && (
        <span id={`${id}-err`} className="tx-type-err" role="alert">
          {bad}
        </span>
      )}
    </form>
  );
});

/** "1.784" (using the locale's thousands separator). */
export const fmtRating = (r: number): string => fmtNum(Math.round(r));

/** "+12" / "−8" with a proper minus sign. */
export const signed = (n: number): string => (n > 0 ? `+${fmtNum(n)}` : n < 0 ? `−${fmtNum(-n)}` : '±0');

/** Engine evaluation from the solver's perspective: "+3.4" / "mate in 2". */
export function evalText(cp: number | null | undefined, mate: number | null | undefined): string {
  if (mate !== null && mate !== undefined) return mate > 0 ? Lv('ματ σε {count} για σένα', 'mate in {count} for you', { count: mate }) : Lv('ματ σε {count} για τον αντίπαλο', 'mate in {count} for the opponent', { count: -mate });
  if (cp === null || cp === undefined) return '';
  const v = (cp / 100).toLocaleString(intlLocale(language()), { minimumFractionDigits: 1, maximumFractionDigits: 1 });
  return cp > 0 ? `+${v}` : cp < 0 ? `−${v.replace('-', '')}` : v;
}
