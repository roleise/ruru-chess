export function compactTable<T>(rows:T[]): T[]|{columns:string[];rows:unknown[][]};
export function compactChatResult<T>(name:string,result:T):T;
export function compactDescription(name:string):string;
export function gameCursorFacts(value: Record<string, unknown>): {cursorPly:number|null;mainlineHalfmoves:number|null;returnedMoveEntries:number|null;movesWindow:unknown;resultPGN:string|null;resultDe:string;summaryDe:string};
