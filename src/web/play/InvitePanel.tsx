/**
 * The invitation of a match ("Match" in "Play"): a friend, a whole team (open challenge: the first member
 * to accept plays, the others watch), or a link for guests with no account, which the waiting screen
 * also shows as a QR code and a code to type in.
 */
import { useState } from 'react';
import { Link2, UserRound, Users } from 'lucide-react';
import { L } from '../i18n.ts';
import { useApp } from '../store.ts';
import { Segmented } from '../components/ui/Segmented.tsx';
import { GameInviteList } from '../social/FriendPick.tsx';
import { accountOf, SOCIAL_HERE } from '../social/social.ts';
import '../social/social.css';

export type InviteVia = 'friend' | 'team' | 'link';
const VIAS: InviteVia[] = ['friend', 'team', 'link'];

export function InvitePanel({
  color,
  tc,
  creating,
  onLink,
  onSend,
}: {
  color: 'white' | 'black' | 'random';
  tc: string;
  /** the link is being created */
  creating: boolean;
  onLink: () => void;
  /** before a friend or team invitation goes out (to remember the settings) */
  onSend: (via: InviteVia) => void;
}) {
  const ui = (useApp((s) => s.settings?.ui) ?? {}) as Record<string, unknown>;
  // the last choice, else Friend for a Friends account and Link without one
  const [via, setVia] = useState<InviteVia>(() => {
    const last = (ui.friend as { via?: InviteVia } | undefined)?.via;
    if (!SOCIAL_HERE) return 'link';
    return last && VIAS.includes(last) ? last : accountOf(ui) ? 'friend' : 'link';
  });
  const shown = SOCIAL_HERE ? via : 'link';

  return (
    <section className="kb-card ff" aria-label={L('Κάλεσε', 'Invite')}>
      <div className="kb-card-h">
        <h2>{L('Κάλεσε', 'Invite')}</h2>
      </div>
      {SOCIAL_HERE && (
        <div className="ff-via">
          <Segmented
            kb
            label={L('Κάλεσε', 'Invite')}
            value={via}
            onChange={setVia}
            options={[
              { value: 'friend', label: L('Φίλος', 'Friend'), icon: UserRound },
              { value: 'team', label: L('Ομάδα', 'Team'), icon: Users },
              { value: 'link', label: 'Link', icon: Link2 },
            ]}
          />
        </div>
      )}
      {shown === 'link' ? (
        <div className="ff-link">
          <p className="ff-link-txt">{L('Για όποιον δεν έχει λογαριασμό: link, QR για το κινητό και κωδικός για τον προβολέα.', 'For anyone without an account: a link, a QR code for phones and a code for the projector.')}</p>
          <button type="button" className="kb-btn primary lg" disabled={creating} onClick={onLink}>
            <Link2 aria-hidden />
            {creating ? L('Δημιουργία…', 'Creating…') : L('Φτιάξε link', 'Create link')}
          </button>
          <span className="faint small">{L('Το όνομα που γράφεις και οι κινήσεις περνούν από server (Cloudflare) και σβήνουν περίπου μία μέρα μετά.', 'The name you type and the moves pass through a server (Cloudflare) and are deleted about a day later.')}</span>
        </div>
      ) : (
        <GameInviteList key={shown} to={shown} color={color} tc={tc} onSend={() => onSend(shown)} />
      )}
    </section>
  );
}
