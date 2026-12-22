export interface EBoardMoveHint {
  fen: string;
  uci: string;
}
export interface EBoardState {
  boardType?: 'chesslink' | 'chessnut-air';
  available: boolean;
  phase: 'disconnected' | 'connecting' | 'connected';
  transport: 'usb' | 'bluetooth' | null;
  name: string;
  ports: string[];
  error: string;
  placement: string;
  rotated: boolean;
  orientationKnown?: boolean;
  orientationMode?: 'automatic' | 'manual';
  firmware?: string;
  owner: string;
  guidance: string;
}
export interface EBoardInput {
  owner: string;
  baseFen: string;
  revision: string;
  kind: 'move' | 'takeback';
  uci?: string;
  steps?: number;
}
