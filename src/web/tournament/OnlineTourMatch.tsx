/**
 * Live Online Board for a Human-vs-Human pairing inside a Private Tournament (via `play.ruruchess.com`):
 * - Creates a live room with the exact tournament clock & player names.
 * - Shows a 1-click Copy Link + QR code for the opponent (joins in any browser with zero account/Ruru!).
 * - Plays or watches LIVE right inside the tournament tab, and automatically records the official
 *   result + complete PGN to the tournament database the moment the game ends!
 */
import { useEffect, useRef, useState } from 'react';
import { Activity, ArrowLeft, Check, Copy, Link2, QrCode, Radio } from 'lucide-react';
import { hostOf } from '../../core/autosave.ts';
import { roomPgn } from '../../core/online.ts';
import { qrSvg } from '../../core/qr.ts';
import type { GameRef } from '../../core/tournament/state.ts';
import type { Player, Result } from '../../core/tournament/types.ts';
import { L } from '../i18n.ts';
import { OnlineGame } from '../online/OnlineGame.tsx';
import { useOnlineVoice } from '../online/onlineVoice.tsx';
import { useOnlineRoom } from '../online/useRoom.ts';
import type { BlindfoldMode } from '../play/session.ts';
import { newTabId, useApp } from '../store.ts';
import { useBoardSettings } from '../tactics/common.tsx';
import { patchTournamentPgnHeaders } from './botMatch.ts';

export interface OnlineTourRoom {
  ref: GameRef;
  roundLabel: string;
  date: string;
  white: Player;
  black: Player;
  server: string;
  roomId: string;
  token: string;
}

export function OnlineTourMatch({
  tournamentName,
  room,
  onRecordGame,
  onBack,
}: {
  tournamentName: string;
  room: OnlineTourRoom;
  onRecordGame: (ref: GameRef, result: Result, pgn: string) => Promise<string>;
  onBack: () => void;
}) {
  const bs = useBoardSettings();
  const settings = useApp((s) => s.settings);
  const ui = (settings?.ui ?? {}) as Record<string, unknown>;
  const conn = useOnlineRoom(room.server, room.roomId, room.token, { name: room.white.name });
  const [copied, setCopied] = useState(false);
  const [showQr, setShowQr] = useState(false);
  const [recorded, setRecorded] = useState(false);
  const [blind, setBlind] = useState<BlindfoldMode>('off');
  const savedOnce = useRef(false);

  const inviteUrl = `${room.server.replace(/\/+$/, '')}/g/${room.roomId}`;
  const state = conn.state;

  // Automatically record the official result + full PGN into the tournament the moment the online game ends
  useEffect(() => {
    if (!state?.result || savedOnce.current) return;
    if (state.result !== '1-0' && state.result !== '0-1' && state.result !== '1/2-1/2') return;
    savedOnce.current = true;
    const tourRes: Result = state.result === '1/2-1/2' ? '1/2' : state.result;
    const rawPgn = roomPgn(state, tournamentName, new Date(), hostOf(room.server));
    const pgn = patchTournamentPgnHeaders(rawPgn, {
      event: tournamentName,
      date: room.date,
      round: room.roundLabel,
      white: room.white.name,
      black: room.black.name,
      whiteElo: room.white.rating,
      blackElo: room.black.rating,
      result: tourRes,
    });
    void onRecordGame(room.ref, tourRes, pgn).then((err) => {
      if (!err) setRecorded(true);
    });
  }, [state, tournamentName, room, onRecordGame]);

  const copyLink = () => {
    void navigator.clipboard.writeText(inviteUrl).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    });
  };

  return (
    <div className="tx bots tour-game-play">
      <OnlineGame
        conn={conn}
        active
        event={tournamentName}
        site={hostOf(room.server)}
        blind={blind}
        onBlind={setBlind}
        useVoice={useOnlineVoice}
        look={{
          theme: bs.theme,
          pieceSet: bs.pieceSet,
          coordinates: bs.coordinates,
          animationMs: settings?.animationMs ?? 200,
          oneClick: Boolean(ui.oneClick),
          sounds: bs.sounds,
          figurines: ui.notation !== 'letters',
        }}
        head={
          <div className="tour-online-head">
            <div className="tour-online-top">
              <button type="button" className="btn btn-ghost btn-sm" onClick={onBack}>
                <ArrowLeft className="ic" aria-hidden />
                {L('Πίσω στο τουρνουά', 'Back to tournament')}
              </button>
              <span className="kb-pill ok">
                <Radio size={12} aria-hidden />
                {recorded ? L('Αποθηκεύτηκε', 'Saved') : L('Online Live', 'Online Live')}
              </span>
            </div>
            <div className="tour-online-title">
              <b>{`${room.white.name} - ${room.black.name}`}</b>
              <span className="muted small">{`${tournamentName} · ${L('Γύρος', 'Round')} ${room.roundLabel}`}</span>
            </div>
            <div className="tour-online-linkrow">
              <Link2 size={13} aria-hidden />
              <input className="kb-input" readOnly value={inviteUrl} onFocus={(e) => e.currentTarget.select()} />
              <button type="button" className="kb-btn sm primary" onClick={copyLink}>
                {copied ? <Check size={13} aria-hidden /> : <Copy size={13} aria-hidden />}
                {copied ? L('Αντιγράφηκε', 'Copied') : L('Αντιγραφή link', 'Copy link')}
              </button>
              <button
                type="button"
                className="kb-btn sm"
                title={L('Κωδικός QR', 'QR code')}
                onClick={() => setShowQr((v) => !v)}
              >
                <QrCode size={13} aria-hidden />
              </button>
            </div>
            {showQr && (
              <div
                className="tour-online-qr"
                dangerouslySetInnerHTML={{ __html: qrSvg(inviteUrl) }}
              />
            )}
          </div>
        }
        endActions={(rawPgn) => (
          <>
            <button type="button" className="btn btn-primary btn-sm" onClick={onBack}>
              {L('Πίσω στο τουρνουά', 'Back to tournament')}
            </button>
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              onClick={() =>
                useApp.getState().openTab({
                  id: newTabId('game'),
                  kind: 'game',
                  title: `${room.white.name} - ${room.black.name}`,
                  pgn: rawPgn,
                })
              }
            >
              <Activity className="ic" aria-hidden />
              {L('Ανάλυση', 'Analyse')}
            </button>
          </>
        )}
      />
    </div>
  );
}
