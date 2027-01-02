/** "Tournaments > name" in the category bar of the "Play" tab: where you are and the way back. */
import { ChevronRight } from 'lucide-react';
import { L } from '../../i18n.ts';

export function Crumb({ home, here, onHome }: { home: string; here: string; onHome: () => void }) {
  return (
    <nav className="play-crumb" aria-label={L('Διαδρομή', 'Breadcrumb')}>
      <span className="play-vr" aria-hidden />
      <button type="button" className="kb-link" onClick={onHome}>
        {home}
      </button>
      <ChevronRight size={14} aria-hidden />
      <b>{here}</b>
    </nav>
  );
}
