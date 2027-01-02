/**
 * When the next Swiss round does not pair with the colour rules: relax them for this round, end the tournament, or
 * play fewer rounds. The choices come from pairPlan (core), worked out before the dialog opens.
 */
import { useState, type ReactNode } from 'react';
import { Info, TriangleAlert } from 'lucide-react';
import type { PairChoice } from '../../core/tournament/assist.ts';
import { Dialog } from '../components/ui.tsx';
import { L, Lv } from '../i18n.ts';
import type { TourCtx } from './store.ts';

type Choice = 'relax' | 'end' | 'fewer';

export function PairingDialog({ ctx, plan, onClose }: { ctx: TourCtx; plan: PairChoice; onClose: () => void }) {
  const s = ctx.doc.state;
  const [rev0] = useState(ctx.doc.rev);
  const n = s.rounds.length + 1;
  const R = s.settings.rounds;
  const endAfter = plan.kind === 'finish' ? null : plan.endAfter;
  const fewer = plan.kind === 'finish' ? plan.fewer : null;
  const [choice, setChoice] = useState<Choice>(plan.kind === 'end' ? 'end' : 'relax');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const run = async (c: Choice) => {
    setBusy(true);
    setError('');
    let e = '';
    if (c === 'relax') e = await ctx.change({ op: 'nextRound', relaxColors: true }, rev0);
    else if (c === 'end' && endAfter !== null) e = await ctx.change({ op: 'setRounds', rounds: endAfter }, rev0);
    else if (c === 'fewer' && fewer !== null) {
      e = await ctx.change({ op: 'setRounds', rounds: fewer }, rev0);
      if (!e) e = await ctx.change({ op: 'nextRound' });
    }
    if (e) {
      setError(e);
      setBusy(false);
    } else onClose();
  };

  const opt = (c: Choice, title: string, text: string) => (
    <label className={`tour-opt${choice === c ? ' on' : ''}`}>
      <input type="radio" name="tour-pair" checked={choice === c} onChange={() => setChoice(c)} />
      <span>
        <b>{title}</b>
        <span>{text}</span>
      </span>
    </label>
  );
  const endOpt =
    endAfter !== null &&
    opt('end', Lv('Τέλος τουρνουά μετά τον γύρο {n}', 'End the tournament after round {n}', { n: endAfter }), L('Η κατάταξη μένει όπως είναι τώρα.', 'The standings stay as they are now.'));
  const relaxTitle = L('Χαλάρωσε τα χρώματα μόνο σε αυτόν τον γύρο', 'Relax the colours in this round only');
  const cancel = (
    <button type="button" className="kb-btn" onClick={onClose}>
      {L('Ακύρωση', 'Cancel')}
    </button>
  );
  const go = (
    <button type="button" className="kb-btn primary" disabled={busy} onClick={() => void run(choice)}>
      {L('Συνέχεια', 'Continue')}
    </button>
  );

  let title: string;
  let body: ReactNode;
  let footer: ReactNode;
  if (plan.kind === 'relax') {
    title = Lv('Ο γύρος {n} δεν βγαίνει με τους κανόνες των χρωμάτων', 'Round {n} cannot be paired with the colour rules', { n });
    body = (
      <>
        <p className="tour-dtext">
          {L(
            "Για να μην ξαναπαίξουν δύο παίκτες μεταξύ τους, κάποιος πρέπει να πάρει το ίδιο χρώμα πιο πολλές φορές απ' όσο επιτρέπεται (π.χ. τρίτη φορά στη σειρά τα Λευκά).",
            'So that no two players meet again, someone has to get the same colour more often than allowed (e.g. White for the third time in a row).',
          )}
        </p>
        {opt('relax', relaxTitle, L('Βγαίνουν τα ζευγάρια. Ο κανόνας των χρωμάτων σπάει σε αυτόν τον γύρο.', 'The round is paired. The colour rule is broken in this round.'))}
        {endOpt}
      </>
    );
    footer = (
      <>
        {cancel}
        {go}
      </>
    );
  } else if (plan.kind === 'finish') {
    title = Lv('Ο γύρος {n} βγαίνει, αλλά τότε το τουρνουά δεν φτάνει ως τον γύρο {r}', 'Round {n} can be paired, but then the tournament cannot reach round {r}', { n, r: R });
    body = (
      <>
        <p className="tour-dtext">
          {L(
            'Με τους κανόνες των χρωμάτων, όποια ζευγάρια κι αν μπουν τώρα, σε κάποιον επόμενο γύρο δεν θα υπάρχουν ζευγάρια που δεν έχουν ξαναπαίξει.',
            'With the colour rules, whatever pairs are made now, in a later round there will be no pairs left that have not met before.',
          )}
        </p>
        {opt(
          'relax',
          relaxTitle,
          Lv('Βγαίνουν τα ζευγάρια και μπορούν να παιχτούν και οι {r} γύροι. Ο κανόνας των χρωμάτων σπάει σε αυτόν τον γύρο.', 'The round is paired and all {r} rounds can be played. The colour rule is broken in this round.', { r: R }),
        )}
        {fewer !== null &&
          opt(
            'fewer',
            Lv('Λιγότεροι γύροι: {k} αντί για {r}', 'Fewer rounds: {k} instead of {r}', { k: fewer, r: R }),
            Lv('Ο γύρος {n} βγαίνει με τους κανόνες των χρωμάτων και το τουρνουά τελειώνει στον γύρο {k}.', 'Round {n} is paired with the colour rules and the tournament ends with round {k}.', { n, k: fewer }),
          )}
      </>
    );
    footer = (
      <>
        {cancel}
        {go}
      </>
    );
  } else {
    title = Lv('Ο γύρος {n} δεν βγαίνει', 'Round {n} cannot be paired', { n });
    body = (
      <>
        <p className="tour-dtext">
          {L(
            'Δεν υπάρχουν αρκετά ζευγάρια που δεν έχουν ξαναπαίξει, ακόμα κι αν χαλαρώσουν τα χρώματα. Η εφαρμογή δεν βάζει ποτέ δύο παίκτες να ξαναπαίξουν μεταξύ τους.',
            'There are not enough pairs that have not met before, even with relaxed colours. The app never pairs two players who have already played each other.',
          )}
        </p>
        {endOpt}
        <div className="kb-callout tour-info">
          <Info size={16} aria-hidden />
          <span>
            {L(
              'Αν κάποιος που δήλωσε απουσία τελικά ήρθε, σβήσε την απουσία από τους «Παίκτες» και δοκίμασε ξανά.',
              'If someone who announced an absence came after all, remove the absence in “Players” and try again.',
            )}
          </span>
        </div>
      </>
    );
    footer = (
      <>
        <button
          type="button"
          className="kb-btn"
          onClick={() => {
            ctx.go('players');
            onClose();
          }}
        >
          {L('Πίσω στους παίκτες', 'Back to the players')}
        </button>
        {endAfter !== null && (
          <button type="button" className="kb-btn primary" disabled={busy} onClick={() => void run('end')}>
            {Lv('Τέλος μετά τον γύρο {n}', 'End after round {n}', { n: endAfter })}
          </button>
        )}
      </>
    );
  }

  return (
    <Dialog title={title} onClose={onClose} width={640} footer={footer}>
      <div className="tour-dlg">
        <span className="tour-wico" aria-hidden>
          <TriangleAlert size={20} />
        </span>
        <div className="tour-dbody">
          {body}
          {error && <p className="tour-ferr">{error}</p>}
        </div>
      </div>
    </Dialog>
  );
}
