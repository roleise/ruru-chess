export interface BookHit {
  id: string;
  title: string;
  opening: string[];
  source: string;
  result: string;
  ply: number;
  own: boolean;
  side: 'white' | 'black';
}

export interface BookMove {
  san: string;
  uci: string;
  games: BookHit[];
}

export interface BookLine {
  id: string;
  owner: string;
  title: string;
  source: string;
  moves: string[];
}

export interface PersonalBook {
  id: string;
  names: string[];
  players: string[];
  total: number;
  duplicates: number;
  skipped: number;
  lines: BookLine[];
}

export interface BookPosition {
  fen: string;
  matches: number;
  continuations: number;
  moves: BookMove[];
  references: Array<{ name: string; total: number; counts: Record<string, number> }>;
}
