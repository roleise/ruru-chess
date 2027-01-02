/** The friends and teams behind the names that the Assistant gives: the user sees them in full and says yes or no. */
import type { Friend, TeamRow } from '../../core/social.ts';

export interface InviteTarget {
  to: { peer: string } | { team: string };
  /** as shown to the user: Name#TAG of a friend, name of a team */
  name: string;
}

const norm = (s: string) => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().trim();

/** The same name first, then one that begins with it, then one that has it somewhere. */
function best<T extends { name: string }>(all: T[], name: string): T | undefined {
  const q = norm(name);
  if (!q) return undefined;
  return all.find((x) => norm(x.name) === q) ?? all.find((x) => norm(x.name).startsWith(q)) ?? all.find((x) => norm(x.name).includes(q));
}

export function findInvited(names: string[], friends: Friend[], teams: TeamRow[]): { found: InviteTarget[]; unknown: string[] } {
  const found = new Map<string, InviteTarget>();
  const unknown: string[] = [];
  for (const name of names) {
    const friend = best(friends.filter((f) => f.state === 'friend'), name);
    const team = friend ? undefined : best(teams.filter((t) => t.state === 'member'), name);
    if (friend) found.set(friend.id, { to: { peer: friend.id }, name: `${friend.name}#${friend.tag}` });
    else if (team) found.set(team.id, { to: { team: team.id }, name: team.name });
    else unknown.push(name);
  }
  return { found: [...found.values()], unknown };
}
