import { assistantError } from './assistantText.ts';
import { useEffect, useState } from 'react';
import type { AnswerLevel, AnswerQuality, QualityCase } from '../../core/assistant/types.ts';
import { api } from '../api.ts';
import { Dialog } from '../components/ui.tsx';
import { L, language } from '../i18n.ts';

export function answerLevelTitle(level: AnswerLevel) {
  return level === 'simple' ? L('Σύντομη', 'Brief') : L('Επίπεδο συλλόγου', 'Club level');
}

export function AnswerPicker({ level, onChange }: { level: AnswerLevel; onChange: (level: AnswerLevel) => void }) {
  return (
    <select aria-label={L('Επίπεδο απάντησης', 'Answer level')} value={level}
      onChange={event => onChange(event.target.value as AnswerLevel)}>
      <option value="simple">{answerLevelTitle('simple')}</option>
      <option value="club">{answerLevelTitle('club')}</option>
    </select>
  );
}

function QualityDetails({ report }: { report: AnswerQuality }) {
  return (
    <div className="qa-details">
      <dl>
        <dt>{L('Κάλυψη', 'Coverage')}</dt><dd>{report.coverage}% · {report.earned}/{report.total}</dd>
        <dt>{L('Ακρίβεια', 'Precision')}</dt><dd>{report.precision}% · {report.correct}/{report.checked}</dd>
        <dt>{L('Αφαίρεση για παρουσίαση', 'Presentation deduction')}</dt><dd>{report.deduction}</dd>
        <dt>{L('Τοπική βαθμολογία', 'Local score')}</dt><dd>{report.score}/100</dd>
      </dl>
      {report.missing.length > 0 && <>
        <strong>{L('Δηλώσεις που λείπουν', 'Missing statements')}</strong>
        <ul>{report.missing.map((fact, i) => <li key={i}>{fact}</li>)}</ul>
      </>}
    </div>
  );
}

export function CheckAnswer({ report, level }: { report: AnswerQuality; level: AnswerLevel }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" className="qa-check" onClick={() => setOpen(true)}>{L('Έλεγχος απάντησης', 'Check answer')}</button>
      {open && <Dialog title={L('Έλεγχος απάντησης', 'Check answer') + ' · ' + answerLevelTitle(level)}
        onClose={() => setOpen(false)} width={450}>
        <QualityDetails report={report} />
      </Dialog>}
    </>
  );
}

export function QualityOverview({ onClose }: { onClose: () => void }) {
  const [cases, setCases] = useState<QualityCase[]>();
  const [error, setError] = useState('');
  useEffect(() => {
    const controller = new AbortController();
    api.get<QualityCase[]>('/api/assistant/quality?lang=' + language(), { signal: controller.signal })
      .then(setCases, err => { if (!controller.signal.aborted) setError(assistantError(err)); });
    return () => controller.abort();
  }, []);
  return (
    <Dialog title={L('Έλεγχος ποιότητας', 'Quality check')} onClose={onClose} width={600}>
      {error && <span role="alert">{error}</span>}
      {!cases && !error && <span role="status">{L('Έλεγχος…', 'Checking…')}</span>}
      {cases && <div className="qa-overview">
        <p>{cases.length} · {L('Δοκιμαστικές θέσεις', 'Test positions')} · {L('Και τα δύο επίπεδα', 'Both answer levels')}</p>
        {cases.map(item => <section key={item.title}>
          <h3>{item.title}</h3>
          {(['simple', 'club'] as const).map(level => (
            <details key={level} className="qa-case">
              <summary>{answerLevelTitle(level)} · {item[level].quality.score}/100</summary>
              <p>{item[level].text}</p>
              <QualityDetails report={item[level].quality} />
            </details>
          ))}
        </section>)}
      </div>}
    </Dialog>
  );
}
