export function compactTable<T>(rows:T[]): T[]|{columns:string[];rows:unknown[][]};
export interface EngineOptionReferences { columns:string[]; rowRefs:number[]; sharedRows:'engineOptionRows' }
export function compactEngineInventory<T extends {options?:unknown[]}>(engines:T[]): {engines:Array<Omit<T,'options'> & {options?:T['options']|{columns:string[];rows:unknown[][]}|EngineOptionReferences}>;engineOptionRows?:{columns:string[];rows:unknown[][]}};
export function compactChatResult<T>(name:string,result:T):T;
export function compactDescription(name:string):string;
export function gameCursorFacts(value: Record<string, unknown>): {cursorPly:number|null;fullmoveNumber:number|null;currentSide:string|null;lastMoveSide:string|null;resultStatusDe:string;mainlineHalfmoves:number|null;returnedMoveEntries:number|null;movesWindow:unknown;resultPGN:string|null;resultDe:string;summaryDe:string};
