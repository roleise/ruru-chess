/**
 * Lightweight Book View rendered inside BoardWindow's notation column.
 * Displays the active GameController in clean book-page typography (readable prose paragraphs,
 * clickable move chips synced with ctrl.node, indented left-bordered variation blocks),
 * plus an optional compact bar for Exercise Mode, Prev/Next + Contents TOC popover, and 1-click AI Translation.
 */
import { Fragment, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  BookOpen,
  Check,
  ChevronLeft,
  ChevronRight,
  Eye,
  FileText,
  Languages,
  List,
  Loader2,
  Puzzle,
  Search,
  Square,
} from 'lucide-react';
import type { GameNode } from '../../core/game.ts';
import { APP_LANGS, type AppLang } from '../../core/lang.ts';
import { isMoveNag, isPrefixNag, nagSymbol } from '../../core/nag.ts';
import { api, onServerEvent } from '../api.ts';
import { useAssistantStore } from '../assistant/store.ts';
import { displaySan, type NotationStyle } from '../components/Notation.tsx';
import { type GameController, useController } from '../gameModel.ts';
import { L, fmtNum, language } from '../i18n.ts';
import { reportError, useApp } from '../store.ts';
import './books.css';

interface BookTocItem {
  id: number;
  order: number;
  chapter: string;
  title: string;
  subtitle: string;
  kind: 'text' | 'game' | 'exercise';
  plies: number;
  hasFen: boolean;
  isExercise: boolean;
  solved: boolean;
  white: string;
  black: string;
  event: string;
  round: string;
}

export interface BookNotationViewProps {
  ctrl: GameController;
  style: NotationStyle;
  dbId?: string;
  gameId?: number;
  isBookDb: boolean;
  hideFuture?: boolean;
  isExerciseMode?: boolean;
  onToggleExerciseMode?: () => void;
  onMoveContext?: (node: GameNode, x: number, y: number) => void;
  onEditComment?: (node: GameNode, before: boolean) => void;
  onNavigateGame?: (nextGameId: number) => void;
  onTranslated?: () => void;
}

function splitParagraphs(text: string): string[] {
  return text
    .split(/\n{2,}/)
    .map((p) => p.trim())
    .filter(Boolean);
}

export function BookNotationView({
  ctrl,
  style,
  dbId,
  gameId,
  isBookDb,
  hideFuture = false,
  isExerciseMode = false,
  onToggleExerciseMode,
  onMoveContext,
  onEditComment,
  onNavigateGame,
  onTranslated,
}: BookNotationViewProps) {
  useController(ctrl);
  const toast = useApp((s) => s.toast);
  const configVersion = useAssistantStore((s) => s.configVersion);

  const game = ctrl.game;
  const current = ctrl.node;
  const h = game.headers;
  const rootRef = useRef<HTMLDivElement>(null);
  const tocPopRef = useRef<HTMLDivElement>(null);

  // Ordered TOC (fetched only when viewing a game inside a book database)
  const [toc, setToc] = useState<BookTocItem[]>([]);
  const [tocOpen, setTocOpen] = useState(false);
  const [tocFilter, setTocFilter] = useState('');
  const [tocKind, setTocKind] = useState<'all' | 'text' | 'game' | 'exercise'>('all');

  // Optional 1-click AI Translation (when AI Assistant is configured & ready)
  const [aiReady, setAiReady] = useState(false);
  const [trOpen, setTrOpen] = useState(false);
  const [trLang, setTrLang] = useState<AppLang>(() => (language() === 'el' ? 'el' : 'en'));
  const [translating, setTranslating] = useState<{ done: number; total: number } | null>(null);

  useEffect(() => {
    if (!dbId) {
      setAiReady(false);
      return;
    }
    let alive = true;
    void api
      .get<{ ready: boolean }>('/api/assistant/config')
      .then((r) => {
        if (alive) setAiReady(Boolean(r.ready));
      })
      .catch(() => {
        if (alive) setAiReady(false);
      });
    return () => {
      alive = false;
    };
  }, [dbId, configVersion]);

  useEffect(() => {
    if (!dbId) return;
    return onServerEvent('bookTranslate', (p: { dbId?: string; done: number; total: number; running: boolean }) => {
      if (p?.dbId !== dbId) return;
      if (p.running) setTranslating({ done: p.done, total: Math.max(1, p.total) });
      else setTranslating(null);
    });
  }, [dbId]);

  useEffect(() => {
    if (!dbId || !isBookDb) {
      setToc([]);
      return;
    }
    let alive = true;
    void api
      .get<{ items: BookTocItem[] }>(`/api/assistant/book-toc/${dbId}`)
      .then((r) => {
        if (alive) setToc(r.items);
      })
      .catch(() => {
        if (alive) setToc([]);
      });
    return () => {
      alive = false;
    };
  }, [dbId, isBookDb]);

  // Close Contents popover on outside click or Escape
  useEffect(() => {
    if (!tocOpen) return;
    const onDown = (e: MouseEvent) => {
      if (tocPopRef.current && !tocPopRef.current.contains(e.target as Node)) setTocOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setTocOpen(false);
    };
    window.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [tocOpen]);

  // Keep active move visible while stepping with board arrows or clicking
  useEffect(() => {
    const el = rootRef.current?.querySelector('.bnv-mv.on');
    el?.scrollIntoView({ block: 'nearest' });
  }, [current]);

  const activeIdx = useMemo(() => (gameId ? toc.findIndex((x) => x.id === gameId) : -1), [toc, gameId]);
  const prevItem = activeIdx > 0 ? toc[activeIdx - 1] : null;
  const nextItem = activeIdx >= 0 && activeIdx + 1 < toc.length ? toc[activeIdx + 1] : null;

  const hasMixedKinds = useMemo(() => {
    const kinds = new Set(toc.map((t) => t.kind));
    return kinds.size > 1;
  }, [toc]);

  const filteredToc = useMemo(() => {
    const q = tocFilter.trim().toLowerCase();
    return toc.filter((it) => {
      if (tocKind !== 'all' && it.kind !== tocKind) return false;
      if (!q) return true;
      return (
        it.title.toLowerCase().includes(q) ||
        it.chapter.toLowerCase().includes(q) ||
        it.subtitle.toLowerCase().includes(q)
      );
    });
  }, [toc, tocFilter, tocKind]);

  const isExerciseWithSolution = Boolean(
    (h.Exercise !== undefined || h.BookKind === 'exercise') && game.root.children.length > 0,
  );
  const isTextOnly = h.BookKind === 'text' && game.root.children.length === 0;
  const showTocNav = Boolean(dbId && isBookDb && toc.length > 1 && onNavigateGame);
  const showTranslate = Boolean(dbId && aiReady);
  const showBar = isExerciseWithSolution || showTocNav || showTranslate;

  const runTranslation = async () => {
    if (!dbId || translating) return;
    setTranslating({ done: 0, total: 1 });
    try {
      const r = await api.post<{ translatedGames: number; translatedComments: number }>('/api/assistant/translate-db', {
        dbId,
        targetLang: trLang,
      });
      toast(
        `${L('Μεταφράστηκαν', 'Translated')} ${fmtNum(r.translatedComments)} ${L('σχόλια σε', 'comments across')} ${fmtNum(r.translatedGames)} ${L('ενότητες', 'entries')}`,
        'ok',
      );
      setTrOpen(false);
      // Reload TOC titles too
      if (isBookDb) {
        api
          .get<{ items: BookTocItem[] }>(`/api/assistant/book-toc/${dbId}`)
          .then((res) => setToc(res.items))
          .catch(() => {});
      }
      onTranslated?.();
    } catch (err) {
      if (!/Ακυρώθηκε|Aborted/i.test((err as Error).message)) reportError(err);
    } finally {
      setTranslating(null);
    }
  };

  const cancelTranslation = () => {
    if (!dbId) return;
    void api.post(`/api/assistant/translate-db/${dbId}/cancel`, {}).catch(() => {});
  };

  // Path from root to current node (used when hideFuture is active)
  const pathNodes = useMemo(() => {
    const out: GameNode[] = [];
    for (let n: GameNode | null = current; n && !n.isRoot; n = n.parent) out.push(n);
    out.reverse();
    return out;
  }, [current]);

  const moveChip = (n: GameNode, forceNum: boolean, isMainline: boolean): ReactNode => {
    const white = n.whiteMoved(game.startTurn);
    const num = n.moveNumber(game.startFullmove, game.startTurn);
    const label = white ? `${num}.` : forceNum ? `${num}...` : '';
    const preNags = n.nags.filter(isPrefixNag);
    const moveNags = n.nags.filter(isMoveNag);
    const posNags = n.nags.filter((g) => !isMoveNag(g) && !isPrefixNag(g));
    const isSelected = n === current;

    return (
      <Fragment key={`chip-${n.id}`}>
        {preNags.map((g) => (
          <span key={`pre-nag-${g}`} className="bnv-nag">
            {nagSymbol(g)}{' '}
          </span>
        ))}
        <button
          type="button"
          className={`bnv-mv${isMainline ? ' main' : ''}${isSelected ? ' on' : ''}`}
          data-node-id={n.id}
          onClick={() => ctrl.goTo(n)}
          onContextMenu={(e) => {
            e.preventDefault();
            ctrl.goTo(n);
            onMoveContext?.(n, e.clientX, e.clientY);
          }}
        >
          {label && <span className="bnv-num">{label}</span>}
          {displaySan(n.san, style)}
          {moveNags.map((g) => (
            <span key={`mn-${g}`} className="bnv-nag">
              {nagSymbol(g)}
            </span>
          ))}
        </button>
        {posNags.map((g) => (
          <span key={`pn-${g}`} className="bnv-nag pos">
            {nagSymbol(g)}
          </span>
        ))}
      </Fragment>
    );
  };

  // Renders a move sequence in clean book layout:
  // - Mainline long comments / multi-paragraph comments become clear prose blocks
  // - Variations become clearly indented blocks with a left accent rule
  const renderLine = (parent: GameNode, depth: number, firstForce: boolean, initialRun?: ReactNode[]): ReactNode => {
    const isMainline = depth === 0;
    if (!parent.children.length) {
      return initialRun?.length ? (
        <div className={isMainline ? 'bnv-line' : 'bnv-var-line'}>{initialRun}</div>
      ) : null;
    }
    const blocks: ReactNode[] = [];
    let inlineRun: ReactNode[] = initialRun ? [...initialRun] : [];
    let cur: GameNode = parent;
    let forceNum = firstForce;

    const flushInline = (key: string) => {
      if (!inlineRun.length) return;
      blocks.push(
        <div key={key} className={isMainline ? 'bnv-line' : 'bnv-var-line'}>
          {inlineRun}
        </div>,
      );
      inlineRun = [];
    };

    while (cur.children.length) {
      const main = cur.children[0];
      const alts = cur.children.slice(1);

      if (main.preComment.trim()) {
        const preText = main.preComment.trim();
        if (isMainline && (preText.includes('\n\n') || preText.length > 90)) {
          flushInline(`fl-pre-${main.id}`);
          blocks.push(
            <div
              key={`pre-blk-${main.id}`}
              className="bnv-prose-block"
              onDoubleClick={() => onEditComment?.(main, true)}
              title={L('Διπλό κλικ για επεξεργασία σχολίου', 'Double-click to edit comment')}
            >
              {splitParagraphs(preText).map((p, idx) => (
                <p key={idx}>{p}</p>
              ))}
            </div>,
          );
          forceNum = true;
        } else {
          inlineRun.push(
            <span
              key={`pre-in-${main.id}`}
              className="bnv-inline-note"
              onDoubleClick={() => onEditComment?.(main, true)}
            >
              {preText}{' '}
            </span>,
          );
          forceNum = true;
        }
      }

      inlineRun.push(moveChip(main, forceNum, isMainline));
      inlineRun.push(' ');
      forceNum = false;

      if (main.comment.trim()) {
        const cText = main.comment.trim();
        const paras = splitParagraphs(cText);
        if (isMainline && (paras.length > 1 || cText.length > 75)) {
          flushInline(`fl-c-${main.id}`);
          blocks.push(
            <div
              key={`c-blk-${main.id}`}
              className="bnv-prose-block"
              onDoubleClick={() => onEditComment?.(main, false)}
              title={L('Διπλό κλικ για επεξεργασία σχολίου', 'Double-click to edit comment')}
            >
              {paras.map((p, idx) => (
                <p key={idx}>{p}</p>
              ))}
            </div>,
          );
          forceNum = true;
        } else {
          inlineRun.push(
            <span
              key={`c-in-${main.id}`}
              className="bnv-inline-note"
              onDoubleClick={() => onEditComment?.(main, false)}
            >
              {cText}{' '}
            </span>,
          );
          forceNum = true;
        }
      }

      if (alts.length) {
        if (isMainline) {
          flushInline(`fl-v-${main.id}`);
          blocks.push(
            <div key={`vars-${main.id}`} className="bnv-vars">
              {alts.map((alt) => (
                <div key={`var-${alt.id}`} className="bnv-var-block">
                  {renderVariationBranch(alt, depth + 1)}
                </div>
              ))}
            </div>,
          );
          forceNum = true;
        } else {
          for (const alt of alts) {
            inlineRun.push(
              <span key={`subv-${alt.id}`} className="bnv-subvar">
                ({renderInlineVariation(alt)}){' '}
              </span>,
            );
          }
          forceNum = true;
        }
      }

      cur = main;
    }

    flushInline(`fl-end-${parent.id}`);
    return blocks;
  };

  const renderVariationBranch = (first: GameNode, depth: number): ReactNode => {
    const items: ReactNode[] = [];
    if (first.preComment.trim()) {
      items.push(
        <span key={`vpre-${first.id}`} className="bnv-inline-note" onDoubleClick={() => onEditComment?.(first, true)}>
          {first.preComment.trim()}{' '}
        </span>,
      );
    }
    items.push(moveChip(first, true, false));
    items.push(' ');
    if (first.comment.trim()) {
      items.push(
        <span key={`vc-${first.id}`} className="bnv-inline-note" onDoubleClick={() => onEditComment?.(first, false)}>
          {first.comment.trim()}{' '}
        </span>,
      );
    }
    return renderLine(first, depth, Boolean(first.comment.trim()), items);
  };

  const renderInlineVariation = (first: GameNode): ReactNode => {
    const out: ReactNode[] = [];
    let cur: GameNode | null = first;
    let force = true;
    while (cur) {
      if (cur.preComment.trim()) {
        out.push(
          <span key={`svpre-${cur.id}`} className="bnv-inline-note" onDoubleClick={() => onEditComment?.(cur!, true)}>
            {cur.preComment.trim()}{' '}
          </span>,
        );
      }
      out.push(moveChip(cur, force, false));
      force = false;
      if (cur.comment.trim()) {
        out.push(' ');
        out.push(
          <span key={`svc-${cur.id}`} className="bnv-inline-note" onDoubleClick={() => onEditComment?.(cur!, false)}>
            {cur.comment.trim()}
          </span>,
        );
        force = true;
      }
      const next: GameNode | null = cur.children[0] ?? null;
      if (next) out.push(' ');
      cur = next;
    }
    return out;
  };

  const chapterHeading = useMemo(() => {
    const ch = (h.BookChapter ?? '').trim();
    if (ch && ch !== '?') return ch;
    if (isTextOnly) {
      const w = (h.White ?? '').trim();
      if (w && w !== '?') return w;
    }
    return '';
  }, [h.BookChapter, h.White, isTextOnly]);

  const rootParas = useMemo(() => splitParagraphs(game.root.comment), [game.root.comment]);

  return (
    <div className={`bnv-root${isTextOnly ? ' is-text-only' : ''}`} ref={rootRef}>
      {showBar && (
        <div className="bnv-bar">
          {showTocNav && (
            <div className="bnv-nav-group" ref={tocPopRef}>
              <button
                type="button"
                className="kb-btn sm"
                disabled={!prevItem}
                title={prevItem ? prevItem.title : L('Προηγούμενο κεφάλαιο', 'Previous chapter')}
                onClick={() => prevItem && onNavigateGame?.(prevItem.id)}
              >
                <ChevronLeft size={14} />
                <span>{L('Προηγούμενο', 'Previous')}</span>
              </button>
              <button
                type="button"
                className={`kb-btn sm${tocOpen ? ' on' : ''}`}
                aria-expanded={tocOpen}
                onClick={() => setTocOpen((o) => !o)}
                title={L('Πίνακας περιεχομένων', 'Table of contents')}
              >
                <List size={14} />
                <span>{L('Περιεχόμενα', 'Contents')}</span>
                {activeIdx >= 0 && (
                  <span className="bnv-idx">
                    {activeIdx + 1}/{toc.length}
                  </span>
                )}
              </button>
              <button
                type="button"
                className="kb-btn sm"
                disabled={!nextItem}
                title={nextItem ? nextItem.title : L('Επόμενο κεφάλαιο', 'Next chapter')}
                onClick={() => nextItem && onNavigateGame?.(nextItem.id)}
              >
                <span>{L('Επόμενο', 'Next')}</span>
                <ChevronRight size={14} />
              </button>

              {tocOpen && (
                <div className="bnv-toc-pop" role="dialog" aria-label={L('Περιεχόμενα', 'Contents')}>
                  <div className="bnv-toc-search">
                    <Search size={13} />
                    <input
                      type="text"
                      value={tocFilter}
                      onChange={(e) => setTocFilter(e.target.value)}
                      placeholder={L('Αναζήτηση κεφαλαίου…', 'Search chapter…')}
                      autoFocus
                    />
                  </div>
                  {hasMixedKinds && (
                    <div className="bnv-toc-chips">
                      {(['all', 'text', 'game', 'exercise'] as const).map((k) => (
                        <button
                          key={k}
                          type="button"
                          className={`bnv-chip${tocKind === k ? ' on' : ''}`}
                          onClick={() => setTocKind(k)}
                        >
                          {k === 'all'
                            ? L('Όλα', 'All')
                            : k === 'text'
                              ? L('Κείμενο', 'Text')
                              : k === 'game'
                                ? L('Παρτίδες', 'Games')
                                : L('Ασκήσεις', 'Exercises')}
                        </button>
                      ))}
                    </div>
                  )}
                  <div className="bnv-toc-list">
                    {filteredToc.map((it) => {
                      const isCur = it.id === gameId;
                      return (
                        <button
                          key={it.id}
                          type="button"
                          className={`bnv-toc-item${isCur ? ' on' : ''}`}
                          onClick={() => {
                            setTocOpen(false);
                            if (it.id !== gameId) onNavigateGame?.(it.id);
                          }}
                        >
                          <span className={`bnv-toc-ic${it.kind === 'exercise' ? ' ex' : ''}`}>
                            {it.kind === 'text' ? (
                              <FileText size={13} />
                            ) : it.kind === 'exercise' ? (
                              <Puzzle size={13} />
                            ) : (
                              <BookOpen size={13} />
                            )}
                          </span>
                          <span className="bnv-toc-txt">
                            <span className="bnv-toc-title">{it.title}</span>
                            {it.subtitle && <span className="bnv-toc-sub">{it.subtitle}</span>}
                          </span>
                          {it.kind === 'exercise' && it.solved && <Check size={12} className="bnv-solved" />}
                        </button>
                      );
                    })}
                    {!filteredToc.length && <div className="bnv-toc-empty">{L('Δεν βρέθηκαν ενότητες.', 'No sections found.')}</div>}
                  </div>
                </div>
              )}
            </div>
          )}

          {isExerciseWithSolution && onToggleExerciseMode && (
            <button
              type="button"
              className={`kb-btn sm${isExerciseMode ? ' on' : ''}`}
              onClick={onToggleExerciseMode}
            >
              {hideFuture ? (
                <>
                  <Eye size={14} />
                  <span>{L('Εμφάνιση λύσης', 'Show solution')}</span>
                </>
              ) : (
                <>
                  <Puzzle size={14} />
                  <span>{L('Λειτουργία Άσκησης', 'Exercise Mode')}</span>
                </>
              )}
            </button>
          )}

          {showTranslate && (
            <div className="bnv-tr-group">
              {translating ? (
                <div className="bnv-tr-busy">
                  <Loader2 size={13} className="bnv-spin" />
                  <span>
                    {translating.done}/{translating.total}
                  </span>
                  <button type="button" className="kb-btn sm" onClick={cancelTranslation} title={L('Ακύρωση', 'Cancel')}>
                    <Square size={11} />
                  </button>
                </div>
              ) : trOpen ? (
                <div className="bnv-tr-bar">
                  <select
                    value={trLang}
                    onChange={(e) => setTrLang(e.target.value as AppLang)}
                    aria-label={L('Γλώσσα μετάφρασης', 'Translation language')}
                  >
                    {APP_LANGS.map((l) => (
                      <option key={l.code} value={l.code}>
                        {l.name}
                      </option>
                    ))}
                  </select>
                  <button type="button" className="kb-btn sm primary" onClick={() => void runTranslation()}>
                    {L('Μετάφραση', 'Translate')}
                  </button>
                  <button type="button" className="kb-btn sm" onClick={() => setTrOpen(false)}>
                    ×
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  className="kb-btn sm"
                  onClick={() => setTrOpen(true)}
                  title={L('Μετάφραση σχολίων βιβλίου με AI (διατηρεί 100% το δέντρο κινήσεων)', 'AI-translate book comments (preserves move tree 100%)')}
                >
                  <Languages size={14} />
                  <span>{L('AI Μετάφραση', 'AI Translate')}</span>
                </button>
              )}
            </div>
          )}
        </div>
      )}

      <article className="bnv-article">
        {chapterHeading && <h3 className="bnv-chapter">{chapterHeading}</h3>}

        {rootParas.length > 0 && (
          <div
            className="bnv-prose-block bnv-intro"
            onDoubleClick={() => onEditComment?.(game.root, false)}
            title={L('Διπλό κλικ για επεξεργασία σχολίου', 'Double-click to edit comment')}
          >
            {rootParas.map((p, idx) => (
              <p key={idx}>{p}</p>
            ))}
          </div>
        )}

        {hideFuture ? (
          <div className="bnv-body">
            {pathNodes.length > 0 && (
              <div className="bnv-line">
                {pathNodes.map((n, idx) => (
                  <Fragment key={`p-${n.id}`}>
                    {moveChip(n, idx === 0, true)}{' '}
                    {n.comment.trim() && (
                      <span className="bnv-inline-note" onDoubleClick={() => onEditComment?.(n, false)}>
                        {n.comment.trim()}{' '}
                      </span>
                    )}
                  </Fragment>
                ))}
              </div>
            )}
            <div className="bnv-hidden-sol">
              <Puzzle size={15} />
              <span>
                {L(
                  'Η λύση είναι κρυμμένη. Παίξε τη σωστή κίνηση στη σκακιέρα ή πάτα «Εμφάνιση λύσης».',
                  'The solution is hidden. Play the right move on the board or click "Show solution".',
                )}
              </span>
              {onToggleExerciseMode && (
                <button type="button" className="kb-btn sm" onClick={onToggleExerciseMode}>
                  <Eye size={13} />
                  <span>{L('Εμφάνιση λύσης', 'Show solution')}</span>
                </button>
              )}
            </div>
          </div>
        ) : game.root.children.length > 0 ? (
          <div className="bnv-body">
            {renderLine(game.root, 0, true)}
            {h.Result && h.Result !== '*' && <div className="bnv-result">{h.Result}</div>}
          </div>
        ) : (
          !rootParas.length && (
            <div className="bnv-empty" onDoubleClick={() => onEditComment?.(game.root, false)}>
              {L('Κενή ενότητα.', 'Empty section.')}
            </div>
          )
        )}
      </article>
    </div>
  );
}
