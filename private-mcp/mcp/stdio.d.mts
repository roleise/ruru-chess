export function decodeConsoleArguments(args: unknown, schema: unknown): unknown;
export function serveStdio(url?: string, tokenFile?: string, resolveConnection?: () => Promise<{url: string; token: string}>, options?: {previewText?:boolean;compact?:boolean;allowedTools?:Set<string>}): Promise<void>;
export function addImageMetadata<T>(result: T, previewText?:boolean, fen?:string): T;
export function positionFacts(fen: unknown): {fen:string;sideToMove:"white"|"black";pieceSquares:Record<string,string>;pieceSquaresDe:Record<string,string>;inCheck?:boolean;checkmate?:boolean;stalemate?:boolean;status?:string;mateInOneMoves?:string[];checkingMoves?:string[];summaryDe?:string;summaryEn?:string}|undefined;
export function addPositionFacts<T>(result:T):T;
