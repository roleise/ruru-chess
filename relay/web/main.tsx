/**
 * Guest page: opened via the /g/<id> link sent by the host from Ruru. Requires no
 * installation or account; the guest token stays in their browser so they can rejoin the same game.
 */
// before the components, which bring their own styles: online.css has the last word on this page
import '../../src/web/styles.css';
import '../../src/web/tactics/tactics.css';
import '../../src/web/play/play.css';
import '../../src/web/online/online.css';
import '../../src/web/watch/watch.css';
import { StrictMode, Suspense, lazy, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { Copy, Download, Moon, Radio, Swords } from 'lucide-react';
import { CONTACT_EMAIL } from '../../src/core/features.ts';
import { APP_LANGS, isAppLang, normalizeLang, type AppLang } from '../../src/core/lang.ts';
import { L, language, loadLanguage, setLanguage } from '../../src/web/i18n.ts';
import { parseRoomCode } from '../../src/core/online.ts';
import { OnlineGame } from '../../src/web/online/OnlineGame.tsx';
import { useOnlineRoom } from '../../src/web/online/useRoom.ts';
import type { BlindfoldMode } from '../../src/web/play/session.ts';
import { FriendsRace } from '../../src/web/race/FriendsRace.tsx';
import { AnalysisPage } from './analysis.tsx';
import { LegalText, legalTitle, type LegalDoc } from '../../src/web/components/LegalText.tsx';

// separate chunk: license texts are not downloaded by users joining a game
const Licenses = lazy(() => import('./licenses.tsx'));

const read = (k: string): string | null => {
  try {
    return localStorage.getItem(k);
  } catch {
    return null;
  }
};
const write = (k: string, v: string) => {
  try {
    localStorage.setItem(k, v);
  } catch {
    // private browsing: the game session continues while the page stays open
  }
};

const LANG_KEY = 'kb.online.lang';
/** one or two columns beside the board of a shared analysis */
const COLS_KEY = 'kb.online.cols';
const saved = read(LANG_KEY);
const detectBrowserLang = (): AppLang => {
  for (const tag of navigator.languages ?? [navigator.language]) {
    const hit = normalizeLang(tag, 'en');
    if (hit !== 'en' || tag.toLowerCase().startsWith('en')) return hit;
  }
  return 'en';
};
const initialLang: AppLang = isAppLang(saved) ? saved : detectBrowserLang();
setLanguage(initialLang);

const ROOM = /^\/g\/([a-z2-9]{8})\/?$/.exec(location.pathname)?.[1] ?? null;
const SHARED = /^\/a\/([a-z2-9]{8})\/?$/.exec(location.pathname)?.[1] ?? null;
const RACE = /^\/r\/([a-z2-9]{8})\/?$/.exec(location.pathname)?.[1] ?? null;

const LEGAL = (/^\/(terms|privacy)\/?$/.exec(location.pathname)?.[1] ?? null) as LegalDoc | null;
const LICENSES = /^\/licenses\/?$/.test(location.pathname);

function Page() {
  const [lang, setLang] = useState<AppLang>(language());
  const changeLang = async (next: AppLang) => {
    await loadLanguage(next);
    write(LANG_KEY, next);
    setLang(next);
  };
  const licensesTitle = L('Κώδικας και άδειες', 'Code and licences');
  const docTitle = LICENSES ? licensesTitle : LEGAL ? legalTitle(LEGAL) : null;
  document.title = docTitle
    ? `${docTitle} - Ruru Chess`
    : SHARED
      ? L('Κοινή ανάλυση - Ruru', 'Shared analysis - Ruru')
      : RACE
        ? L('Νυχτερινή πτήση - Ruru', 'Night Flight - Ruru')
        : L('Παρτίδα σκάκι - Ruru', 'Chess game - Ruru');
  return (
    <div className="ol-page" key={lang}>
      <header className="ol-top">
        <img src="/icon.png" alt="" />
        <span>Ruru</span>
        <span className="faint small">· {docTitle ?? (SHARED ? L('Κοινή ανάλυση', 'Shared analysis') : RACE ? L('Νυχτερινή πτήση', 'Night Flight') : L('Παρτίδα με φίλο', 'Game with a friend'))}</span>
        <span className="ol-spacer" />
        <select
          className="btn btn-ghost btn-sm"
          value={lang}
          aria-label={L('Γλώσσα', 'Language')}
          title={L('Γλώσσα', 'Language')}
          onChange={(e) => void changeLang(e.target.value as AppLang)}
        >
          {APP_LANGS.map((l) => (
            <option key={l.code} value={l.code}>
              {l.name}
            </option>
          ))}
        </select>
      </header>
      {ROOM ? (
        <Join id={ROOM} kind="game" />
      ) : SHARED ? (
        <Join id={SHARED} kind="analysis" />
      ) : RACE ? (
        <Join id={RACE} kind="race" />
      ) : LICENSES ? (
        <main className="ol-legal">
          <Suspense fallback={null}>
            <Licenses />
          </Suspense>
        </main>
      ) : LEGAL ? (
        <main className="ol-legal">
          <LegalText doc={LEGAL} />
        </main>
      ) : (
        <div className="tx">
          <NoRoom />
        </div>
      )}
      <p className="faint small" style={{ textAlign: 'center', padding: '0 16px 12px' }}>
        {L(
          'Το όνομα που γράφεις, οι κινήσεις, η παρτίδα και το chat περνούν από server (Cloudflare) και σβήνουν περίπου μία μέρα μετά την τελευταία δραστηριότητα. Χωρίς λογαριασμό, cookies ή παρακολούθηση. Επικοινωνία και αναφορές: ',
          'The name you type, the moves, the game and the chat pass through a server (Cloudflare) and are deleted about a day after the last activity. No account, cookies or tracking. Contact and reports: ',
        )}
        <a href={`mailto:${CONTACT_EMAIL}`}>{CONTACT_EMAIL}</a>
        {' · '}
        <a href="/terms" target="_blank" rel="noreferrer">
          {legalTitle('terms')}
        </a>
        {' · '}
        <a href="/privacy" target="_blank" rel="noreferrer">
          {legalTitle('privacy')}
        </a>
        {' · '}
        <a href="/licenses" target="_blank" rel="noreferrer">
          {licensesTitle}
        </a>
      </p>
    </div>
  );
}

// the code under the QR code (e.g. on a projector) is the game id: "abcd efgh" opens /g/abcdefgh
function NoRoom() {
  const [code, setCode] = useState('');
  const [wrong, setWrong] = useState(false);
  return (
    <form
      className="ol-join"
      onSubmit={(e) => {
        e.preventDefault();
        const id = parseRoomCode(code);
        if (id) location.assign(`/g/${id}`);
        else setWrong(true);
      }}
    >
      <h1>{L('Παρτίδα με φίλο', 'Game with a friend')}</h1>
      <p className="muted">{L('Άνοιξε το link της παρτίδας που σου έστειλαν από το Ruru.', 'Open the game link you were sent from Ruru.')}</p>
      <label className="field">
        <span className="field-label">{L('Έχεις κωδικό;', 'Have a code?')}</span>
        <input
          className="input"
          autoFocus
          value={code}
          maxLength={20}
          placeholder="abcd efgh"
          autoComplete="off"
          autoCapitalize="none"
          spellCheck={false}
          aria-invalid={wrong}
          onChange={(e) => {
            setCode(e.target.value);
            setWrong(false);
          }}
        />
      </label>
      {wrong && (
        <span className="ol-code-err" role="alert">
          {L('Λάθος κωδικός. Έχει 8 γράμματα και ψηφία.', 'Wrong code. It has 8 letters and digits.')}
        </span>
      )}
      <button type="submit" className="btn btn-primary bots-start" disabled={!code.trim()}>
        <Swords className="ic" aria-hidden />
        {L('Μπες στην παρτίδα', 'Join the game')}
      </button>
    </form>
  );
}

function Join({ id, kind }: { id: string; kind: 'game' | 'analysis' | 'race' }) {
  const tokenKey = `kb.${kind === 'game' ? 'online' : kind === 'analysis' ? 'share' : 'race'}.${id}`;
  const [token] = useState(() => read(tokenKey));
  const [name, setName] = useState(() => read('kb.online.name') ?? '');
  const [joined, setJoined] = useState(Boolean(token));
  const [cols, setCols] = useState<1 | 2>(() => (read(COLS_KEY) === '1' ? 1 : 2));

  if (!joined) {
    // (kept as it is typed: another language starts the page over)
    const rename = (v: string) => {
      setName(v);
      write('kb.online.name', v);
    };
    const go = () => {
      rename(name.trim());
      setJoined(true);
    };
    return (
      <div className="tx">
      <form
        className="ol-join"
        onSubmit={(e) => {
          e.preventDefault();
          go();
        }}
      >
        <h1>
          {kind === 'game'
            ? L('Σε προσκάλεσαν σε μια παρτίδα σκάκι', 'You are invited to a chess game')
            : kind === 'analysis'
              ? L('Σε προσκάλεσαν σε κοινή ανάλυση', 'You are invited to a shared analysis')
              : L('Σε προσκάλεσαν σε Νυχτερινή πτήση', 'You are invited to a Night Flight race')}
        </h1>
        <label className="field">
          <span className="field-label">{L('Το όνομά σου', 'Your name')}</span>
          <input className="input" autoFocus maxLength={24} value={name} placeholder={L('Φίλος', 'Friend')} onChange={(e) => rename(e.target.value)} />
        </label>
        <button type="submit" className="btn btn-primary bots-start">
          {kind === 'race' ? <Moon className="ic" aria-hidden /> : <Swords className="ic" aria-hidden />}
          {kind === 'game' ? L('Μπες στην παρτίδα', 'Join the game') : kind === 'analysis' ? L('Μπες στην ανάλυση', 'Join the analysis') : L('Μπες στον αγώνα', 'Join the race')}
        </button>
        <span className="faint small">{L('Δεν χρειάζεται λογαριασμός ούτε εγκατάσταση.', 'No account or installation needed.')}</span>
      </form>
      </div>
    );
  }
  const who = name.trim() || L('Φίλος', 'Friend');
  if (kind === 'analysis') {
    const pickCols = (n: 1 | 2) => {
      setCols(n);
      write(COLS_KEY, String(n));
    };
    return <AnalysisPage id={id} token={token} name={who} cols={cols} onCols={pickCols} onToken={(t) => write(tokenKey, t)} />;
  }
  if (kind === 'race')
    return (
      <div className="tx">
        <FriendsRace server={location.origin} id={id} token={token} name={who} onToken={(t) => write(tokenKey, t)} />
      </div>
    );
  return <Game id={id} token={token} name={who} onToken={(t) => write(tokenKey, t)} />;
}

function Game({ id, token, name, onToken }: { id: string; token: string | null; name: string; onToken: (t: string) => void }) {
  const conn = useOnlineRoom(location.origin, id, token, { name, onToken });
  const [blind, setBlind] = useState<BlindfoldMode>('off');
  const [copied, setCopied] = useState(false);
  const [sharing, setSharing] = useState(false);
  const download = (pgn: string) => {
    const url = URL.createObjectURL(new Blob([pgn], { type: 'application/x-chess-pgn' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = `ruru-chess-${id}.pgn`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  const openShared = async (pgn: string, existingId?: string) => {
    const aid = existingId || conn.state?.analysisId || undefined;
    if (aid) {
      location.href = `/a/${aid}`;
      return;
    }
    if (sharing) return;
    setSharing(true);
    try {
      const res = await fetch('/api/analysis/new', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name, pgn, rules: true }),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const r = (await res.json()) as { id: string; token: string };
      write(`kb.share.${r.id}`, r.token);
      conn.send({ t: 'share', analysisId: r.id });
      setTimeout(() => {
        location.href = `/a/${r.id}`;
      }, 80);
    } catch {
      setSharing(false);
    }
  };
  return (
    <div className="tx bots">
      <OnlineGame
        conn={conn}
        active
        event={L('Παρτίδα με φίλο', 'Game with a friend')}
        look={{ sounds: true, figurines: true }}
        blind={blind}
        onBlind={setBlind}
        onJoinAnalysis={(aid) => {
          location.href = `/a/${aid}`;
        }}
        endActions={(pgn) => (
          <>
            <button
              type="button"
              className="btn btn-primary btn-sm"
              disabled={sharing}
              onClick={() => void openShared(pgn, conn.state?.analysisId ?? undefined)}
            >
              <Radio className="ic ic-sm" aria-hidden />
              {sharing ? L('Άνοιγμα…', 'Opening…') : L('Κοινή ανάλυση', 'Shared analysis')}
            </button>
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              onClick={() =>
                void navigator.clipboard?.writeText(pgn).then(
                  () => setCopied(true),
                  () => {},
                )
              }
            >
              <Copy className="ic ic-sm" aria-hidden />
              {copied ? L('Αντιγράφηκε', 'Copied') : L('Αντιγραφή PGN', 'Copy PGN')}
            </button>
            <button type="button" className="btn btn-secondary btn-sm" onClick={() => download(pgn)}>
              <Download className="ic ic-sm" aria-hidden />
              {L('Κατέβασμα PGN', 'Download PGN')}
            </button>
          </>
        )}
      />
    </div>
  );
}

const root = createRoot(document.getElementById('root')!);
const start = () =>
  root.render(
    <StrictMode>
      <Page />
    </StrictMode>,
  );
// The page opens once, in its language: a name that is being typed or a game that was joined does not start over when the
// words come. Where they are late, it opens in English and they take their place.
if (initialLang === 'en' || initialLang === 'el') start();
else {
  const late = setTimeout(start, 4000);
  const ready = () => {
    clearTimeout(late);
    start();
  };
  loadLanguage(initialLang).then(ready, ready);
}
