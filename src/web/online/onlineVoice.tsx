/**
 * Spoken moves in a game with a friend: the microphone, and the voice that says the moves of the friend. Only inside the
 * program, which has the speech model: on the page that the friend opens from the link moves are played and typed.
 */
import { useEffect, useLayoutEffect, useState } from 'react';
import { Position, START_FEN } from '../../core/chess.ts';
import { Game } from '../../core/game.ts';
import { GameController, useController } from '../gameModel.ts';
import { L } from '../i18n.ts';
import { SpeakMoves } from '../play/Blindfold.tsx';
import { cancelSpeech, speakMove, speakPrompt, unlockSpeech } from '../speech.ts';
import { useApp } from '../store.ts';
import { useVoiceMoves, VoiceButton, VoiceCalibrateButton, VoiceLine } from '../windows/voiceMoves.tsx';
import type { UseOnlineVoice } from './OnlineGame.tsx';

export const useOnlineVoice: UseOnlineVoice = ({ active, waiting, moves, sans, me, blind, play, takeback, back, forward, flip, sanOf }) => {
  const ui = useApp((s) => s.settings?.ui) as Record<string, unknown> | undefined;
  const toast = useApp((s) => s.toast);
  const [chosen, setChosen] = useState<boolean | null>(null);
  const speakOn = chosen ?? (blind || ui?.voiceSpeakOpponent === true);
  useEffect(() => {
    if (speakOn) unlockSpeech();
    else cancelSpeech();
  }, [speakOn]);
  useEffect(() => cancelSpeech, []);

  // the position the microphone listens for: the last one of the game, which only the server changes
  const [ctrl] = useState(() => new GameController());
  useController(ctrl);
  const line = moves.join(' ');
  useLayoutEffect(() => {
    const game = new Game();
    const pos = Position.fromFen(START_FEN);
    let node = game.root;
    for (const uci of line.split(' ').filter(Boolean)) {
      const m = pos.parseUci(uci);
      node = game.addMove(node, m, pos);
      pos.makeMove(m);
    }
    ctrl.game = game;
    ctrl.goTo(node);
  }, [ctrl, line]);

  const say = (san: string | undefined) => (san ? speakMove(san) : speakPrompt('no-moves'));
  const voice = useVoiceMoves({
    ctrl,
    active,
    handsFree: ui?.voiceHandsFree === true,
    pushToTalk: ui?.voicePushToTalk === true,
    // a move that was heard wrong stays, unless the friend gives it back: it asks more often
    careful: true,
    strict: true,
    spokenFeedback: speakOn,
    choices: null,
    pick: () => {},
    play,
    undo: () => {
      takeback();
      return false;
    },
    repeat: () => say(sans.filter((_, i) => i % 2 === (me === 'w' ? 1 : 0)).at(-1)),
    back,
    forward,
    flip,
    toast,
  });

  const wait = waiting ? L('Θα λες τις κινήσεις σου μόλις έρθει ο φίλος σου', 'You can say your moves as soon as your friend joins') : undefined;
  return {
    button: <VoiceButton voice={voice} wait={wait} />,
    said: wait ? (
      blind && <span className="muted small">{wait}</span>
    ) : (
      <>
        <VoiceCalibrateButton voice={voice} />
        <VoiceLine voice={voice} sanOf={sanOf} />
      </>
    ),
    numbers: voice.numbers,
    speech: <SpeakMoves on={speakOn} onToggle={() => setChosen(!speakOn)} onRepeat={sans.length ? () => say(sans.at(-1)) : null} />,
    repeat: () => say(sans.at(-1)),
    onMove: (san) => speakOn && speakMove(san, { queue: true }),
  };
};
