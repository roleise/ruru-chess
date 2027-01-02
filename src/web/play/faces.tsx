/**
 * Portraits of the opponents: owls drawn here (no images), one drawing for all of them, in the manner of the app's icon:
 * flat colours in two tones, light from the left, no outlines. Each stands for a kind of owl and has the tufts and the eyes
 * of that kind (barn, snowy, little and tawny owls have a round head; horned, eagle and long-eared owls have tufts), its own
 * colours and one thing of its own, and a face that changes with the game. Leela, Maia and the engine with the user's
 * settings are owls too.
 */
import type { ReactNode } from 'react';
import type { BotSpec } from '../../core/play/bots.ts';

/** How it feels about the game. */
export type Mood = 'calm' | 'think' | 'happy' | 'worried' | 'surprised' | 'proud' | 'sad';

/** What shows on its face after a move, from its own evaluations (centipawns): a sudden change first, then who is better. */
export function feeling(before: number | null, now: number | null): Mood {
  if (now === null) return 'calm';
  if (before !== null && now - before <= -250) return 'surprised';
  return now >= 250 ? 'happy' : now <= -250 ? 'worried' : 'calm';
}

interface Look {
  bg: string;
  feathers: string;
  /** around the eyes, and the belly */
  face: string;
  /** from the beak over the eye to the side of the head, or to the tip of the tuft */
  brow: string;
  eyes: keyof typeof EYES;
  /** of the eyes, 1 = as usual */
  size?: number;
  pupil?: number;
  beak?: string;
  /** none: a round head */
  tufts?: keyof typeof TUFTS;
  /** heart-shaped face of a barn owl */
  heart?: boolean;
  /** a kinder look: how much higher the brow is over the beak */
  kind?: number;
  /** eyelids at rest: how low they are on the outer and on the inner side of the eye (-12 = open) */
  lids?: [number, number];
  belly?: string;
  marks?: keyof typeof MARKS;
  markColor?: string;
  /** behind the owl, on its head (under the brows), and in front of everything */
  back?: ReactNode;
  hat?: ReactNode;
  front?: ReactNode;
  /** other colours for its right half */
  right?: Look;
}

/** An owl that is not on a portrait. */
type Figure = Omit<Look, 'bg'>;

/** The tip of the left tuft. */
const TUFTS = { plain: [18, 15], small: [22, 19], tall: [22, 9], wide: [13, 18] } as const;

/** Owls have yellow, orange or nearly black eyes. The second tone is the shadow of the brow. */
const EYES = {
  yellow: ['#f6cf45', '#d9a01f'],
  gold: ['#f6ab2f', '#d07f17'],
  orange: ['#ee862c', '#bf5f18'],
  amber: ['#cf8a35', '#9a5f1e'],
  dark: ['#5a3a2c', '#38221a'],
} as const;

/** Feathers of the belly, on it and on the forehead. */
const MARKS = {
  bars: 'M38 90h7M46.5 90h7M55 90h7M34 95.5h7M42.5 95.5h7M51 95.5h7M59.5 95.5h7',
  drops: 'M41 87v4.5M50 87v4.5M59 87v4.5M36.5 94v4.5M45.5 94v4.5M54.5 94v4.5M63.5 94v4.5',
  chevrons: 'M38 88l3.5 3 3.5-3M46.5 88l3.5 3 3.5-3M55 88l3.5 3 3.5-3M42 94.5l3.5 3 3.5-3M51 94.5l3.5 3 3.5-3',
} as const;

const INK = '#1b1820';

/** Adjust color darker (amt < 0) or lighter (amt > 0). */
function shade(hex: string, amt: number): string {
  const n = parseInt(hex.slice(1), 16);
  const ch = (v: number) => Math.max(0, Math.min(255, Math.round(amt < 0 ? v * (1 + amt) : v + (255 - v) * amt)));
  return `#${((ch(n >> 16) << 16) | (ch((n >> 8) & 255) << 8) | ch(n & 255)).toString(16).padStart(6, '0')}`;
}

/** What shows only on the right half (an inner svg cuts what is outside it): the side away from the light. */
const RightHalf = ({ children }: { children: ReactNode }) => (
  <svg x="50" y="0" width="50" height="100" viewBox="50 0 50 100">
    {children}
  </svg>
);
/** A flat shape in two tones. */
const Duo = ({ d, fill, dark }: { d: string; fill: string; dark?: string }) => (
  <>
    <path d={d} fill={fill} />
    <RightHalf>
      <path d={d} fill={dark ?? shade(fill, -0.16)} />
    </RightHalf>
  </>
);

/** `count` points of a star around the middle. */
const burst = (count: number, r1: number, r2: number) =>
  `M${Array.from({ length: count * 2 }, (_, i) => {
    const [a, r] = [(Math.PI * i) / count, i % 2 ? r1 : r2];
    return `${(50 + r * Math.sin(a)).toFixed(1)} ${(50 - r * Math.cos(a)).toFixed(1)}`;
  }).join('L')}Z`;

const LOOKS: Record<string, Look> = {
  chick: {
    bg: '#7fb3c8', feathers: '#f0c964', face: '#fbe9b4', brow: '#d9a83c', eyes: 'dark', size: 1.06, pupil: 6.8, beak: '#e58a2c', kind: 4,
    front: (
      <g>
        <Duo d="M33 32Q31 8 50 7t17 25l-6-6-5 7-6-7-6 7-5-7Z" fill="#fbf6ea" />
        <Duo d="M5 104V80l9 6 8-8 8 8 7-7 7 8 6-7 6 7 7-8 7 7 8-8 8 8 9-6v24Z" fill="#fbf6ea" />
      </g>
    ),
  },
  beginner: {
    bg: '#e9b7a6', feathers: '#8e3f5d', face: '#f4d9cf', brow: '#6d2a47', eyes: 'amber', pupil: 6.4, kind: 3, marks: 'chevrons',
    hat: (
      <g>
        <Duo d="M35 29.5 31 12.5l9 7 3-11 7 10 7-10 3 11 9-7-4 17Z" fill="#e8b33d" />
        {[[31, 11.5], [43, 7.5], [57, 7.5], [69, 11.5]].map(([x, y]) => <circle key={x} cx={x} cy={y} r="2.6" fill={x > 50 ? '#c3932e' : '#e8b33d'} />)}
      </g>
    ),
  },
  kid: {
    bg: '#e3b566', feathers: '#7a4a2b', face: '#ecd2a4', brow: '#57301a', eyes: 'dark', size: 1.04, pupil: 6.8, kind: 3,
    front: (
      <g>
        <Duo d="M18 76Q50 92 82 76L74 104H26Z" fill="#f7f1e6" />
        <Duo d="M40 104q0-5 4-6 2.5-3.5 2.6-6.5H43V88.6h3.2a6 6 0 1 1 7.6 0H57v2.900h-3.6q.1 3 2.6 6.500 4 1 4 6Z" fill="#4a2c1a" dark="#33190d" />
      </g>
    ),
  },
  knight: {
    bg: '#c9cf9b', feathers: '#5f6b34', face: '#e7e6bd', brow: '#454f22', eyes: 'orange', tufts: 'tall', kind: 2, belly: '#454f22',
    hat: <Duo d="M41 27Q38 9 53 6q-4 5 2 7 5 3 3 9 4 5-1 10-3 5-7 7-5-5-9-12Z" fill="#33391a" />,
    front: (
      <g>
        <path d="M63 104C65 93 61.5 84 54 78.5L51.8 82.5C46 84 41 88.5 37.5 94.5L41.3 98.5 48.5 95.5C48.5 99 45.5 101 44.5 104Z" fill="#f4f0d8" />
        <path d="M54 78.5C61.5 84 65 93 63 104H58.5C60 94 58.5 87.5 54 78.5Z" fill="#c9c59a" />
        <circle cx="50.3" cy="88" r="1.4" fill="#33391a" />
      </g>
    ),
  },
  cafe: {
    bg: '#9fb0b8', feathers: '#6e6661', face: '#ddd5ca', brow: '#4b4542', eyes: 'yellow', tufts: 'plain', lids: [-8, -3], marks: 'bars',
    front: (
      <g>
        <path d="M82 36l14-6-5 9 6 7-16-3Z" fill="#8f2b27" />
        <Duo d="M16.6 41Q50 27 83.4 41L82.6 33Q50 18 17.4 33Z" fill="#c23c35" />
      </g>
    ),
  },
  student: {
    bg: '#e8d9a8', feathers: '#3f7359', face: '#dcebd9', brow: '#29513e', eyes: 'amber', pupil: 6.4, tufts: 'plain',
    front: (
      <g>
        <g fill="none" stroke="#1f2a30" strokeWidth="2.6">
          <circle cx="34.5" cy="51.5" r="14.5" />
          <circle cx="65.5" cy="51.5" r="14.5" />
          <path d="M49 49q1-1 2 0" />
        </g>
        <Duo d="M12 84Q33 78 50 86 67 78 88 84V104H12Z" fill="#fbf5e4" />
        <path d="M50 86v18M21 88.5q10-2.5 21 .5M22 94q10-2.5 20 .5M58 89q11-3 21-.5M58 94.5q10-3 20-.5" stroke="#a89a7c" strokeWidth="1.5" fill="none" />
      </g>
    ),
  },
  club: {
    bg: '#c7d3dd', feathers: '#4a6079', face: '#dde5ec', brow: '#33465b', eyes: 'yellow', size: 0.88, pupil: 5.4, lids: [-3, -3],
    front: (
      <g>
        <Duo d="M61 86 74 84 78 104H64Z" fill="#a33f2d" />
        <Duo d="M14 74Q50 92 86 74l2 12Q50 104 12 86Z" fill="#c9553c" />
        <path d="M24 78.5l-1.5 12M37 82.5l-1 12M50 84v12M63 82.5l1 12M76 78.5l1.5 12" stroke="#f0dcc0" strokeWidth="3.6" />
      </g>
    ),
  },
  attacker: {
    bg: '#f2c14e', feathers: '#b3341f', face: '#f6cf9f', brow: '#7d1f12', eyes: 'yellow', pupil: 5, tufts: 'wide', lids: [-11, -3], marks: 'chevrons',
    hat: (
      <g>
        <Duo d="M32 29Q27 19 34 11q1 5 5 6.5Q39.5 9 50 4q-1.5 7.5 6 11.5 2-2.5 1-6 10 8 8 22.5Q50 21 32 29Z" fill="#e8641f" />
        <Duo d="M41 28q-1-7 4.5-10.5 1 3.5 3.5 3.5-1-5 3-8 .8 5 4.5 7 4.5 3.5 2.5 9Q50 23 41 28Z" fill="#ffd23f" />
      </g>
    ),
  },
  wall: {
    bg: '#8fa6a0', feathers: '#7d766f', face: '#ded7cc', brow: '#57514c', eyes: 'orange', size: 0.94, lids: [-4, -2],
    front: (
      <g>
        <Duo d="M4 104V76h18v8h18v-8h20v8h18v-8h18v28Z" fill="#dccbb0" />
        <path d="M4 91h92M31 84v7M69 84v7M22 91v10M50 91v10M78 91v10" stroke="#94836a" strokeWidth="1.6" />
      </g>
    ),
  },
  solid: {
    bg: '#5d7a6c', feathers: '#c58f4a', face: '#fbf5e9', brow: '#a06f31', eyes: 'dark', size: 1.04, pupil: 6.8, beak: '#e2c4a2', heart: true, kind: 2, belly: '#a4722f',
    front: (
      <g>
        {[[19, 78], [26.5, 83.5], [35, 87.5], [45, 89.5], [55, 89.5], [65, 87.5], [73.5, 83.5], [81, 78]].map(([x, y]) => (
          <circle key={x} cx={x} cy={y} r="4.9" fill={x > 50 ? '#ddd3c2' : '#fbf7ee'} />
        ))}
      </g>
    ),
  },
  endgame: {
    bg: '#1f2850', feathers: '#4c5a9c', face: '#c9cfea', brow: '#333e78', eyes: 'yellow', pupil: 7, tufts: 'tall', lids: [-1.5, -1.5], marks: 'drops',
    back: <path d="M66 5A47.5 47.5 0 1 1 20 87 52 52 0 0 0 66 5Z" fill="#f3dc8c" />,
  },
  expert: {
    bg: '#3c2466', feathers: '#7b52b5', face: '#e6daf5', brow: '#56348c', eyes: 'yellow', tufts: 'tall', marks: 'chevrons',
    back: <path d={burst(14, 36, 50)} fill="#f0b93f" />,
  },
  hunter: {
    bg: '#dcb65c', feathers: '#1f5c60', face: '#cfe5dd', brow: '#123f43', eyes: 'orange', pupil: 5.2, tufts: 'plain', lids: [-11, -4],
    front: (
      <g>
        {[[50, 33], [32, 90], [50, 91], [68, 90]].map(([x, y]) => (
          <g key={x + y}>
            <ellipse cx={x} cy={y} rx="5.2" ry="3.6" fill="#bfe3d2" />
            <circle cx={x} cy={y} r="2.3" fill="#123f43" />
          </g>
        ))}
        <circle cx="65.5" cy="51.5" r="14.5" fill="none" stroke="#e9b93f" strokeWidth="3" />
        <path d="M78 59q7 12 2 26" stroke="#e9b93f" strokeWidth="1.8" fill="none" />
      </g>
    ),
  },
  master: {
    bg: '#cfa58b', feathers: '#4a3027', face: '#e6cfb4', brow: '#2f1c16', eyes: 'amber', lids: [-8, -8],
    front: (
      <g>
        <Duo d="M4 104Q4 84 26 76l24 14 24-14q22 8 22 28Z" fill="#7c2338" />
        <circle cx="50" cy="90" r="4" fill="#e3b04a" />
        <path d="M64 44Q61 20 84 11 88 30 69 41Z" fill="#f8f2e6" />
        <path d="M64 44Q70 26 84 11 88 30 69 41Z" fill="#d9ccb6" />
      </g>
    ),
  },
  oracle: {
    bg: '#c3c7cc', feathers: '#76695c', face: '#eee7db', brow: '#574c42', eyes: 'yellow', size: 1.04, lids: [-9, -6], marks: 'drops',
    back: <circle cx="50" cy="50" r="46" fill="none" stroke="#9aa0a7" strokeWidth="2.6" strokeLinecap="round" strokeDasharray="0 5.78" />,
    hat: (
      <g>
        <path d="M50 26Q40 17 27 16M50 26Q60 17 73 16" stroke="#4d5a2c" strokeWidth="1.6" fill="none" />
        {[[42, 14, 60], [35, 10.5, 40], [30, 21, -30], [58, 14, -60], [65, 10.5, -40], [70, 21, 30], [50, 15.5, 90]].map(([x, y, t]) => (
          <ellipse key={x} cx={x} cy={y} rx="6" ry="2.7" transform={`rotate(${t} ${x} ${y})`} fill={x > 50 ? '#647637' : '#7f9447'} />
        ))}
      </g>
    ),
  },
  full: {
    bg: '#0f1a33', feathers: '#2563c9', face: '#e9eef8', brow: '#3f86f5', eyes: 'gold', pupil: 5.6, tufts: 'wide', lids: [-11, -4],
    hat: <Duo d="M37 28.5 33 9.5l10 8L50 3.5l7 14 10-8-4 19Q50 22.5 37 28.5Z" fill="#f2c14e" />,
    front: (
      <g>
        <path d="M37 82h26v10q0 8-13 14-13-6-13-14Z" fill="#fff" />
        <path d="M37 82h6.5v6.5H37ZM50 82h6.5v6.5H50ZM43.5 88.5H50V95h-6.5ZM56.5 88.5H63V95h-6.5ZM37 95h6.5v6.5H37ZM50 95h6.5v6.5H50Z" fill="#2563c9" />
      </g>
    ),
  },
  mimic: {
    bg: '#2a2730', feathers: '#efe4cf', face: '#fffaf0', brow: '#cbb996', eyes: 'gold',
    right: { bg: '#efe4cf', feathers: '#2f2b36', face: '#8d8693', brow: '#141218', eyes: 'gold' },
  },
  sprinter: {
    bg: '#f0c63b', feathers: '#33363d', face: '#c9ccd1', brow: '#1d1f24', eyes: 'orange', pupil: 5.4, tufts: 'wide', lids: [-10, -5],
    back: <path d="M0 40h30v5H0ZM0 54h24v5H0ZM0 68h30v5H0ZM70 40h30v5H70ZM76 54h24v5H76ZM70 68h30v5H70Z" fill="#d9a61f" />,
    front: (
      <g>
        <path d="M18.4 37.5Q50 20 81.6 37.5L80.6 30Q50 12.5 19.4 30Z" fill="#8a4b22" />
        {[38, 62].map((x) => (
          <g key={x}>
            <circle cx={x} cy="27" r="10" fill="#c9cdd3" />
            <circle cx={x} cy="27" r="7" fill={x > 50 ? '#2f7f95' : '#47a5bd'} />
            <path d={`M${x - 4.5} 28.5l6-6`} stroke="#d9f1f7" strokeWidth="2" />
          </g>
        ))}
      </g>
    ),
  },
  romantic: {
    bg: '#d98f8a', feathers: '#40302f', face: '#ead2c0', brow: '#261a1a', eyes: 'amber', tufts: 'plain', lids: [-5, -8],
    front: (
      <g>
        <Duo d="M30 80q20 14 40 0l5 11q-8 8-15 3-2 9-10 9t-10-9q-7 5-15-3Z" fill="#f7f1e8" />
        <path d="M33 69Q50 63 71 72" stroke="#3f6b3a" strokeWidth="2.2" fill="none" />
        <path d="M58 67q4-6 10-4-3 6-10 4Z" fill="#4f8448" />
        <circle cx="30" cy="69" r="7.5" fill="#b3202e" />
        <path d="M30 63.5a5.5 5.5 0 0 1 5 7.5M27 73a4.5 4.5 0 0 1-1-7M29 69.5a2 2 0 1 1 2.5 1.5" stroke="#7a0f1c" strokeWidth="1.5" fill="none" />
      </g>
    ),
  },
  north: {
    bg: '#2d5f86', feathers: '#e8edf1', face: '#ffffff', brow: '#b9c7d3', eyes: 'yellow', size: 0.96, pupil: 5.2, beak: '#3b434c', lids: [-10, -4], marks: 'bars', markColor: '#a9b8c4',
    back: <g fill="#cfe3f1">{[[10, 30, 2.6], [17, 14, 1.8], [36, 7, 2.2], [66, 8, 1.7], [84, 15, 2.6], [92, 34, 1.8], [8, 56, 1.8], [93, 60, 2.4], [50, 14, 1.6]].map(([x, y, r]) => <circle key={x} cx={x} cy={y} r={r} />)}</g>,
    hat: <path d="M43 28.5h5M52 28.5h5M46 33h3M51 33h3" stroke="#93a5b3" strokeWidth="2" />,
  },
  leela: {
    bg: '#d6c9ee', feathers: '#6a55a3', face: '#ece5f8', brow: '#4b3a7c', eyes: 'gold', tufts: 'plain',
    front: (
      <g stroke="#4b3a7c" strokeWidth="1.8" fill="#4b3a7c">
        <path d="M39 91.5 50 84.5l11 7M50 84.5v14M39 91.5l11 7 11-7" fill="none" />
        {[[39, 91.5], [50, 84.5], [61, 91.5], [50, 98.5]].map(([x, y]) => <circle key={x + y} cx={x} cy={y} r="2.8" />)}
      </g>
    ),
  },
  maia: {
    bg: '#f0d9a4', feathers: '#3f8b7c', face: '#dcefe8', brow: '#286356', eyes: 'amber', marks: 'bars',
    front: (
      <g>
        <Duo d="M24 33Q26 13 50 13t26 20Q50 24 24 33Z" fill="#2f5597" />
        <Duo d="M22 34Q50 22 78 34l9 5Q50 24 13 39Z" fill="#223f73" />
      </g>
    ),
  },
  custom: {
    bg: '#cdd2d8', feathers: '#7b838d', face: '#e9ecef', brow: '#555d67', eyes: 'yellow', tufts: 'plain',
    front: <path d="M50 81l3 .4 1 3 2.8-1.4 2.4 2-.8 3 2.9 1.2v3.2l-2.9 1.2.8 3-2.4 2-2.8-1.4-1 3h-6l-1-3-2.8 1.4-2.4-2 .8-3-2.9-1.2v-3.2l2.9-1.2-.8-3 2.4-2 2.8 1.4 1-3ZM50 87.5a4 4 0 1 0 .1 0Z" fill="#3f464f" fillRule="evenodd" />,
  },
};

type Tip = readonly [number, number] | undefined;
/** The outline of the head, round or with tufts, and the brow of the left eye (`inner`, `outer`: how much lower it is). */
const headOf = (tip: Tip) => {
  if (!tip) return 'M50 17C29 17 16 31 16 50C16 70 31 83 50 83S84 70 84 50C84 31 71 17 50 17Z';
  const [x, y] = tip;
  return `M50 18C41 18 34 20 29 23Q${x + 5} ${y + 5} ${x} ${y}Q${x - 1} ${y + 10} 18.5 35C16.5 40 16 45 16 50C16 70 31 83 50 83S84 70 84 50C84 45 83.5 40 81.5 35Q${101 - x} ${y + 10} ${100 - x} ${y}Q${95 - x} ${y + 5} 71 23C66 20 59 18 50 18Z`;
};
const browOf = (tip: Tip, inner: number, outer: number) => {
  const over = `M50 ${58 + inner / 2}C47 ${46 + inner} 39 ${39.5 + (inner + outer) / 2} 28 ${37.5 + outer}`;
  const back = `C43 ${29 + inner / 2} 47 ${34 + inner / 2} 50 ${41 + inner / 2}Z`;
  if (!tip) return `${over}C23 ${36.8 + outer} 19.5 ${39 + outer} 16.5 ${45 + outer}C16.5 ${32 + outer} 27 ${24 + outer / 2} 37 ${27 + outer / 2}${back}`;
  const [x, y] = tip;
  return `${over}C22 ${36 + outer} ${x + 1} ${y + 15} ${x} ${y}Q${x + 7} ${y + 8} 36 ${27 + outer / 2}${back}`;
};

/** The left eye: its middle, and the half width of the dark rim and of the iris. */
const [EX, EY, R, IRIS] = [34.5, 51.5, 11.2, 9.9];
/** Part of the left eye that an eyelid covers: from above down to `outer` and `inner` (from the middle, up is negative), or from below. */
function lid(outer: number, inner: number, below = false): string {
  const at = (y: number) => Math.sqrt(Math.max(0, R * R - y * y)) + 0.5;
  return `M${EX - at(outer)} ${EY + outer}A${R + 0.5} ${R + 0.5} 0 0 ${below ? 0 : 1} ${EX + at(inner)} ${EY + inner}Z`;
}

/** What a mood changes: brow [inner, outer], eyelids above [outer, inner], the lower ones, the pupil and where it looks. */
type Expression = { brow: [number, number]; lids?: [number, number]; low?: number; pupil?: number; to?: [number, number]; open?: boolean };
const MOODS: Record<Mood, Expression> = {
  calm: { brow: [0, 0] },
  think: { brow: [1, -1.5], lids: [-6, -5], to: [-2.5, 2.5] },
  happy: { brow: [-3, -2], lids: [-12, -12], low: 4.5, open: true },
  worried: { brow: [-6, 3], lids: [-6, -12], pupil: 4.2, to: [1.5, 1.5] },
  surprised: { brow: [-5, -4], lids: [-12, -12], pupil: 3.6, open: true },
  proud: { brow: [-1, -2], lids: [-1.5, -1.5], low: 7 },
  sad: { brow: [-7, 4], lids: [-1, -7], to: [0, 3] },
};

/** The colour of an owl's feathers. */
export const feathersOf = (id: string): string => (LOOKS[id] ?? LOOKS.custom).feathers;

const MIRROR = 'matrix(-1 0 0 1 100 0)';

function Eye({ look: f, m, right }: { look: Figure; m: Expression; right?: boolean }) {
  const [iris, shadow] = EYES[f.eyes];
  const lids = m.lids ?? f.lids ?? [-9, -8.5];
  const [dx, dy] = m.to ?? [0, 0];
  const r = m.pupil ?? f.pupil ?? 6;
  // both look at the same point in front of them: a little towards the beak
  const x = EX + (right ? -dx : dx) + 0.8;
  const y = EY + dy;
  // the light stays whole under a low eyelid
  const light = Math.max(y - 2.4, EY + Math.max(...lids) + 2.3);
  const lidColor = shade(f.feathers, right ? -0.2 : -0.05);
  return (
    <g transform={`translate(${EX} ${EY}) scale(${f.size ?? 1}) translate(${-EX} ${-EY})`}>
      <circle cx={EX} cy={EY} r={R} fill={shade(f.brow, -0.45)} />
      <circle cx={EX} cy={EY} r={IRIS} fill={iris} />
      <path d={`M${EX - IRIS} ${EY}A${IRIS} ${IRIS} 0 0 1 ${EX + IRIS} ${EY}Q${EX} ${EY - 8} ${EX - IRIS} ${EY}Z`} fill={shadow} />
      <circle cx={x} cy={y} r={r} fill={INK} />
      <circle cx={x + (right ? 2.1 : -2.1)} cy={light} r={Math.min(1.7, r / 3)} fill="#fff" />
      {lids[0] + lids[1] > -23 && <path d={lid(...lids)} fill={lidColor} />}
      {m.low !== undefined && <path d={lid(m.low, m.low, true)} fill={shade(f.face, right ? -0.18 : -0.1)} />}
    </g>
  );
}

function Head({ look: f, m }: { look: Figure; m: Expression }) {
  const tip = f.tufts && TUFTS[f.tufts];
  const beak = f.beak ?? '#e8a033';
  const stern = m === MOODS.calm && f.lids && f.lids[1] > f.lids[0] ? 2.5 : 0;
  const brow = browOf(tip, m.brow[0] + stern - (f.kind ?? 0), m.brow[1]);
  return (
    <>
      <Duo d={headOf(tip)} fill={f.feathers} />
      {f.hat}
      {f.heart ? (
        <Duo d="M50 42C44 31 23 33 20 50c-1 16 15 28 30 31 15-3 31-15 30-31-3-17-24-19-30-8Z" fill={f.face} dark={shade(f.face, -0.09)} />
      ) : (
        <>
          {[MIRROR, undefined].map((t) => (
            <circle key={t ?? ''} cx="33.5" cy="53" r="18.5" fill={shade(f.feathers, t ? -0.34 : -0.22)} transform={t} />
          ))}
          <Duo
            d="M33.5 36.5a16.5 16.5 0 1 0 6 31.9Q44 72 50 78q6-6 10.5-9.6a16.5 16.5 0 1 0 6-31.9Q56 37 50 50 44 37 33.5 36.5Z"
            fill={f.face}
            dark={shade(f.face, -0.09)}
          />
        </>
      )}
      {[undefined, MIRROR].map((t) => (
        <g key={t ?? ''} transform={t}>
          <Eye look={f} m={m} right={!!t} />
          <path d={brow} fill={t ? shade(f.brow, -0.16) : f.brow} />
        </g>
      ))}
      {m.open && <path d="M45 63h10l-5 13Z" fill="#7d2320" />}
      <Duo d={m.open ? 'M50 51 56.5 58Q56 65 50 68 44 65 43.5 58Z' : 'M50 51 56.5 58Q56 66 50 73 44 66 43.5 58Z'} fill={beak} dark={shade(beak, -0.22)} />
    </>
  );
}

function Owl({ look: f, mood }: { look: Look; mood: Mood }) {
  return (
    <>
      <rect width="100" height="100" fill={f.bg} />
      {f.back}
      <Duo d="M4 104C6 86 24 76 50 76S94 86 96 104Z" fill={shade(f.feathers, -0.14)} />
      <path d="M27 104C28 89 37 82 50 82S72 89 73 104Z" fill={f.belly ?? f.face} />
      {f.marks && <path d={MARKS[f.marks]} stroke={f.markColor ?? shade(f.feathers, 0.08)} strokeWidth="2.4" fill="none" />}
      <Head look={f} m={MOODS[mood]} />
      {f.front}
    </>
  );
}

/** Opponent portrait (fills its container; the container cuts it round). */
export function BotFace({ bot, mood = 'calm' }: { bot: Pick<BotSpec, 'id' | 'kind'>; mood?: Mood }) {
  const look = LOOKS[bot.kind === 'maia' ? 'maia' : bot.id] ?? LOOKS.custom;
  return (
    <svg viewBox="0 0 100 100" aria-hidden="true" focusable="false" className={`owl-face is-${mood}`}>
      <Owl look={look} mood={mood} />
      {look.right && (
        <RightHalf>
          <Owl look={look.right} mood={mood} />
        </RightHalf>
      )}
    </svg>
  );
}

/** Two friends, each with a scarf in the colour of the other. */
const FRIENDS: Figure[] = [
  { feathers: '#cf7a36', face: '#fbe6c6', brow: '#9c5220', eyes: 'dark', size: 1.04, pupil: 6.8, kind: 3, marks: 'chevrons' },
  { feathers: '#3b74b4', face: '#e6eff8', brow: '#28558a', eyes: 'gold', tufts: 'plain', kind: 1, marks: 'drops' },
];

/** One of them, standing: body, folded wing on its far side, head and scarf. */
function Friend({ look: f, scarf, to, right }: { look: Figure; scarf: string; to: [number, number]; right?: boolean }) {
  const far = right ? MIRROR : undefined;
  return (
    <>
      <Duo d="M50 74C30 74 15 90 13 112 11.5 132 20 160 50 160S88.5 132 87 112C85 90 70 74 50 74Z" fill={shade(f.feathers, -0.1)} />
      <path d="M50 84C36 84 28 96 27 112 26 134 32 160 50 160S74 134 73 112C72 96 64 84 50 84Z" fill={f.face} />
      <path d={MARKS[f.marks!]} transform="translate(0 37)" stroke={shade(f.feathers, 0.15)} strokeWidth="2.4" fill="none" />
      <path d="M22 86C9 95 4 116 12 146 22 140 28 124 29 106 29 97 27 90 22 86Z" fill={shade(f.feathers, right ? -0.34 : -0.24)} transform={far} />
      <path d="M27 88 23 113l4.5-1.5 3 3 4-2 3.5 2.5L42 95Z" fill={shade(scarf, right ? -0.24 : -0.12)} transform={far} />
      <Head look={f} m={{ brow: [-3, -2], lids: [-12, -12], low: 8, to, open: true }} />
      <Duo d="M26 74.5Q50 92 74 74.5 80 78 80 86.5 50 106 20 86.5 20 78 26 74.5Z" fill={scarf} />
    </>
  );
}

/** Where the three fingers of a wing begin, how light they are, and from where to where they reach. */
const FINGERS = [
  [122.4, -0.04, 80, 97.5],
  [104.6, 0.22, 80, 97.5],
  [113.4, 0.1, 77, 100],
] as const;

/** The near wing of the left one, closed like a fist that touches the middle of the picture: three fingers with claws, as on the foot of an owl. */
function Bump({ color }: { color: string }) {
  return (
    <>
      <path d="M83 117Q87.5 130 79 131.5 78.5 140 70.5 139 67.5 147 59.5 143.5 53 147 48.5 140L47 118Z" fill={shade(color, -0.34)} />
      <path d="M57 98C48 103 43.5 114 44 124 45 133 53 137.5 62 134.5 70 131.5 77 130 84 129.5V107C76 105.5 67 101 57 98Z" fill={shade(color, 0.02)} />
      <path d="M52 111q3 4.5 6 0M60.5 113q3 4.5 6 0M69 114.5q3 4.5 6 0M50.5 121q3 4.5 6 0M59 123q3 4.5 6 0M67.5 123.5q3 4.5 6 0" stroke={shade(color, -0.24)} strokeWidth="2" strokeLinecap="round" fill="none" />
      {FINGERS.map(([y, tone, x, end]) => (
        <g key={y} transform={`translate(0 ${y})`}>
          <path
            d={`M${x} 5.4Q${x + 1} 0 ${x + 7} 0H${end - 4.6}Q${end} 0 ${end} 4.6T${end - 4.6} 9.2H${x + 6}Q${x + 2} 9.2 ${x} 5.4Z`}
            fill={shade(color, tone)}
            stroke={shade(color, -0.42)}
            strokeWidth="1.5"
          />
          <path d={`M${x + 4.6} 1.8Q${x - 2} 2.6 ${x - 3.4} 8.2Q${x + 1} 6.4 ${x + 4.8} 7.4 ${x + 6} 4.6 ${x + 4.6} 1.8Z`} fill="#f4e8cf" />
        </g>
      ))}
    </>
  );
}

/** The picture of "Friend": two owls that bump their wings before the game. */
export function FistBump() {
  const [a, b] = FRIENDS;
  return (
    <svg viewBox="0 0 200 160" preserveAspectRatio="xMidYMax meet" aria-hidden="true" focusable="false">
      <g transform="translate(0 -8)">
        <g transform="translate(-10 23)">
          <Friend look={a} scarf={b.feathers} to={[2.5, 1.5]} />
        </g>
        <g transform="translate(110 23)">
          <Friend look={b} scarf={a.feathers} to={[-2.5, 1.5]} right />
        </g>
        <Bump color={a.feathers} />
        <g transform="matrix(-1 0 0 1 200 0)">
          <Bump color={b.feathers} />
        </g>
        <path d="M100 98V87M90 100.5 84.5 91.5M110 100.5 115.5 91.5M100 138V147M90.5 136 86 143.5M109.5 136 114 143.5" stroke="#f2b933" strokeWidth="3.2" strokeLinecap="round" />
      </g>
    </svg>
  );
}
