/**
 * The pages where one chooses what to do ("Improve", "Play", "Books"): a page of cards, each with a picture and what the user
 * has done there so far. Inside a choice, a single row: the way back, the other choices, and the tools of the page.
 */
import type { ReactNode } from 'react';
import { ArrowLeft, type LucideIcon } from 'lucide-react';
import { L } from '../i18n.ts';
import { useApp } from '../store.ts';
import { BOARD_THEMES, DEFAULT_BOARD_THEME, pieceUrl } from './Board.tsx';
import '../tactics/improve.css';

export interface HubItem<T extends string> {
  id: T;
  icon: LucideIcon;
  name: string;
  /** what one does there, on the card */
  text: string;
  /** `<span>`s, with a dot between them */
  progress?: ReactNode;
  art: ReactNode;
  /** tooltip in the row */
  note?: string;
  guide?: string;
}

/** The cards. `children`: more of the page, below them. */
export function Hub<T extends string>({
  title,
  note,
  items,
  onOpen,
  guide,
  children,
}: {
  title: string;
  note: string;
  items: HubItem<T>[];
  onOpen: (id: T) => void;
  guide?: string;
  children?: ReactNode;
}) {
  return (
    <div className="tx imp-hub-wrap">
      <div className="imp-hub">
        <header className="imp-hub-head">
          <h1 className="kb-title">{title}</h1>
          <p className="muted">{note}</p>
        </header>
        <div className="imp-hub-grid" data-guide={guide} style={{ ['--rows' as string]: Math.ceil(items.length / 2) }}>
          {items.map(({ id, icon: Icon, name, text, progress, art, guide: at }) => (
            <button key={id} type="button" className={`imp-card is-${id}`} data-guide={at} onClick={() => onOpen(id)}>
              <span className="imp-card-txt">
                <span className="imp-card-title">
                  <Icon size={18} strokeWidth={1.75} aria-hidden />
                  {name}
                </span>
                <span className="imp-card-desc">{text}</span>
                <span className="imp-card-progress tnum">{progress}</span>
              </span>
              {art}
            </button>
          ))}
        </div>
        {children}
      </div>
    </div>
  );
}

/** The row inside a choice. `onOpen(null)`: back to the cards. */
export function HubNav<T extends string>({
  title,
  items,
  value,
  onOpen,
  guide,
  children,
}: {
  title: string;
  items: HubItem<T>[];
  value: T;
  onOpen: (id: T | null) => void;
  guide?: string;
  children?: ReactNode;
}) {
  return (
    <nav className="imp-nav" aria-label={title}>
      <button type="button" className="kb-btn ghost sm imp-back" onClick={() => onOpen(null)}>
        <ArrowLeft size={15} aria-hidden />
        {title}
      </button>
      <span className="imp-vr" aria-hidden />
      <div className="imp-quick" data-guide={guide} role="tablist" aria-label={L('Γρήγορη εναλλαγή', 'Quick switch')}>
        {items.map(({ id, icon: Icon, name, note, guide: at }) => (
          <button key={id} type="button" role="tab" data-guide={at} aria-selected={id === value} aria-label={name} title={note} onClick={() => id !== value && onOpen(id)}>
            <Icon size={14} aria-hidden />
            <span className="imp-lbl">{name}</span>
          </button>
        ))}
      </div>
      {children}
    </nav>
  );
}

/** How much is done, as a small bar with words. */
export function HubBar({ done, total, children }: { done: number; total: number; children: ReactNode }) {
  return (
    <span className="imp-part">
      <i style={{ ['--at' as string]: `${(100 * done) / Math.max(1, total)}%` }} />
      {children}
    </span>
  );
}

export interface Corner {
  /** from the top rank, one character a square (FEN letters, a dot for empty) */
  rows: string[];
  /** the square at the top left: file 0 is a */
  file: number;
  rank: number;
  marks: string[];
  /** write the names of the marked squares */
  named?: boolean;
  /** an arrow from the first marked square to the second */
  arrow?: boolean;
}

/** The corner of a real board on a card, with the board and pieces of the user. */
export function BoardCorner({ rows, file, rank, marks, named, arrow }: Corner) {
  const boardTheme = useApp((s) => s.settings?.boardTheme);
  const pieceSet = useApp((s) => s.settings?.pieceSet) ?? 'cburnett';
  const theme = BOARD_THEMES[boardTheme ?? DEFAULT_BOARD_THEME] ?? BOARD_THEMES[DEFAULT_BOARD_THEME];
  return (
    <span className="imp-corner" style={{ gridTemplateColumns: `repeat(${rows[0].length}, 1fr)` }} aria-hidden>
      {rows.flatMap((row, r) =>
        [...row].map((ch, c) => {
          const square = `${'abcdefgh'[file + c]}${rank - r}`;
          const marked = marks.includes(square);
          const piece = ' PNBRQK'.indexOf(ch.toUpperCase());
          return (
            <span
              key={square}
              style={{ background: (file + c + rank - r) % 2 === 1 ? theme.dark : theme.light, boxShadow: marked ? `inset 0 0 0 40px ${theme.lastFrom}` : undefined }}
            >
              {piece > 0 && <img src={pieceUrl(pieceSet, piece + (ch === ch.toLowerCase() ? 8 : 0))} alt="" draggable={false} />}
              {marked && named && square}
            </span>
          );
        }),
      )}
      {arrow && <CornerArrow w={rows[0].length} h={rows.length} at={marks.map((m) => [m.charCodeAt(0) - 96 - file - 0.5, rank - Number(m[1]) + 0.5])} />}
    </span>
  );
}

function CornerArrow({ w, h, at: [[x1, y1], [x2, y2]] }: { w: number; h: number; at: number[][] }) {
  const len = Math.hypot(x2 - x1, y2 - y1);
  const [ux, uy] = [(x2 - x1) / len, (y2 - y1) / len];
  const [tx, ty] = [x2 + ux * 0.12, y2 + uy * 0.12];
  const [bx, by] = [tx - ux * 0.42, ty - uy * 0.42];
  return (
    <svg className="imp-corner-arrow" viewBox={`0 0 ${w} ${h}`}>
      <path d={`M${x1} ${y1}L${bx} ${by}`} strokeWidth="0.15" strokeLinecap="round" />
      <path d={`M${tx} ${ty}L${bx - uy * 0.22} ${by + ux * 0.22}L${bx + uy * 0.22} ${by - ux * 0.22}Z`} className="head" />
    </svg>
  );
}
