export const chatGroups: Readonly<Record<'analysis'|'database'|'game'|'sync',readonly string[]>>;
export function groupTools(group:string): Set<string>;
