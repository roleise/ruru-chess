import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, it } from 'vitest';
import { CbhDatabase } from '../src/server/formats/cbh.ts';

it('reads large CBH files correctly across read-ahead boundaries and random seeks', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ruru-cbh-read-'));
  const file = path.join(dir, 'large.cbh');
  const ids = [1, 1424, 1425, 1426, 50000, 50001];
  const fd = fs.openSync(file, 'w');
  try {
    fs.ftruncateSync(fd, 10 * 1024 * 1024);
    for (const id of ids) {
      const record = Buffer.alloc(46);
      record[0] = 1;
      record.writeUIntBE(id, 9, 3);
      record[29] = id % 255;
      fs.writeSync(fd, record, 0, record.length, id * 46);
    }
  } finally { fs.closeSync(fd); }
  try {
    const db = new CbhDatabase(file);
    try {
      const first = db.record(1);
      for (const id of [...ids, ...ids.slice().reverse()]) {
        expect(db.record(id)).toMatchObject({ id, white: id, round: id % 255 });
      }
      expect(db.record(1)).toEqual(first);
    } finally { db.close(); db.close(); }
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
