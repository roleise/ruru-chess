import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { StudyCommand } from '../../core/assistant/voiceChess.ts';
import { useAssistantStore } from './store.ts';

/** Reuse the chat microphone across tabs, including while the chat panel is closed. */
export function StudyVoice({ active, initial, ready, accepts, run }: {
  active: boolean; initial?: StudyCommand; ready: boolean;
  accepts: (command: StudyCommand) => boolean; run: (command: StudyCommand) => void;
}) {
  const host = useRef<HTMLDivElement>(null);
  const [pending, setPending] = useState<StudyCommand[]>(initial ? [initial] : []);
  const handler = useRef(accepts);
  useLayoutEffect(() => { handler.current = accepts; });
  useLayoutEffect(() => {
    if (!active || !host.current) return;
    const studyVoice = { host: host.current, run: (command: StudyCommand) => {
      if (!handler.current(command)) return false;
      setPending(queue => [...queue, command]);
      return true;
    } };
    useAssistantStore.setState({ studyVoice });
    return () => {
      if (useAssistantStore.getState().studyVoice === studyVoice) useAssistantStore.setState({ studyVoice: null });
    };
  }, [active]);
  useEffect(() => {
    if (!active || !ready || !pending.length) return;
    setPending(queue => queue.slice(1));
    run(pending[0]);
  }, [active, ready, pending, run]);
  return <div ref={host} className="zc-study-voice" />;
}
