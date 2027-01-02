import { Position } from '../../core/chess.ts';
import type { TobyAnalysis, TobyMoment } from '../../core/toby.ts';
import { L, language } from '../i18n.ts';
import { notation } from './moveLabel.ts';
import { tobyPercent } from './TobyReplies.tsx';
import './tobyMoments.css';

export function tobyEvaluation(score: Pick<TobyMoment['moves'][number]['score'], 'type' | 'value'>) {
  if (score.type === 'mate') return (score.value < 0 ? '−' : '+') + 'M' + Math.abs(score.value);
  return (score.value / 100).toLocaleString(language(), {
    minimumFractionDigits: 2, maximumFractionDigits: 2, signDisplay: 'exceptZero',
  });
}

export function TobyMoments({ analysis, ply }: { analysis?: TobyAnalysis; ply?: number }) {
  if (!analysis) return null;
  const { profile, moments, unavailable } = analysis;
  const shown = moments.filter(m => ply === undefined || m.ply === ply);
  const missing = unavailable.filter(n => ply === undefined || n === ply);
  if (!shown.length && !missing.length) return null;
  const timeControl = profile.timeControl === 'Classical' ? L('Κλασικό', 'Classical') : profile.timeControl;
  return <div className="toby-moments">
    <strong>{L('Πιθανότερες κινήσεις στις κρίσιμες θέσεις', 'Most likely moves in critical positions')}</strong>
    <small>{profile.source} · {L('Λευκά', 'White')} {profile.whiteRating} · {L('Μαύρα', 'Black')} {profile.blackRating} · {timeControl}</small>
    {shown.map(moment => {
      const pos = Position.fromFen(moment.fen);
      const prefix = pos.fullmove + (pos.turn === 0 ? '.' : '…');
      return <table key={moment.ply} aria-label={L('Ημικίνηση', 'Half-move') + ' ' + moment.ply}>
        <thead><tr>
          <th>{L('Ημικίνηση', 'Half-move')} {moment.ply}</th>
          <th>Toby</th>
          <th title={L('Αξιολόγηση από την πλευρά των λευκών', 'Evaluation from White’s perspective')}>Stockfish</th>
        </tr></thead>
        <tbody>{moment.moves.map(move => <tr key={move.uci}>
          <td>{prefix}{notation(move.san)}</td>
          <td>{tobyPercent(move.probability)}</td>
          <td>{tobyEvaluation(move.score)}</td>
        </tr>)}</tbody>
      </table>;
    })}
    {!!missing.length && <small>{L('Δεν υπάρχουν πιθανότητες από τον Toby.', 'Toby probabilities unavailable.')} · {missing.join(', ')}</small>}
    <small>{L('Αξιολόγηση από την πλευρά των λευκών', 'Evaluation from White’s perspective')}</small>
  </div>;
}
