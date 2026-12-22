export function compactTable<T>(rows:T[]): T[]|{columns:string[];rows:unknown[][]};
export function compactChatResult<T>(name:string,result:T):T;
export function compactDescription(name:string):string;
