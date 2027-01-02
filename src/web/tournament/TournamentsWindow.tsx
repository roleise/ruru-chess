/**
 * "Tournaments" category of the "Play" tab: private in-app and OTB tournaments kept on this computer. Home (list and
 * classes), "New tournament" and one tournament. The breadcrumb sits in the category bar (TournamentCrumb).
 */
import { useEffect } from 'react';
import { Crumb } from '../components/ui/Crumb.tsx';
import { L } from '../i18n.ts';
import { Home } from './Home.tsx';
import { NewTournament } from './NewTournament.tsx';
import { goTo, useTour, watchTournaments } from './store.ts';
import { TournamentPage } from './TournamentPage.tsx';
import './tournament.css';

export function TournamentsWindow() {
  const page = useTour((s) => s.page);
  useEffect(() => watchTournaments(), []);
  return (
    <div className="kb-wrap tour">
      {page.page === 'home' && <Home />}
      {page.page === 'new' && <NewTournament />}
      {page.page === 'open' && <TournamentPage key={page.id} id={page.id} />}
    </div>
  );
}

/** "Tournaments > New tournament" or "Tournaments > name", in the category bar. */
export function TournamentCrumb() {
  const page = useTour((s) => s.page);
  const list = useTour((s) => s.list);
  if (page.page === 'home') return null;
  const item = page.page === 'open' ? list?.find((t) => t.id === page.id) : undefined;
  const here = page.page === 'new' ? L('Νέο τουρνουά', 'New tournament') : item && !item.broken ? item.name : '';
  return <Crumb home={L('Τουρνουά', 'Tournaments')} here={here} onHome={() => goTo({ page: 'home' })} />;
}
