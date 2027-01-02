import { clockRows, timeControl, seconds } from "./clocks.mjs";
import { chess } from "./schach.mjs";
import { createHash } from "node:crypto";

function emptyBucket() {
  return { moves: 0, bookMoves: 0, clockMoves: 0, timed: 0, total: 0, pressure: 0, normal: 0,
    checkedPressure: 0, checkedNormal: 0, errorsPressure: 0, errorsNormal: 0, errorsUnknown: 0, unknown: 0 };
}

function addRow(bucket, row) {
  bucket.moves++;
  if (row.bookMove) bucket.bookMoves++;
  if (row.clock != null) bucket.clockMoves++;
  if (row.spent != null) {
    bucket.total += row.spent;
    bucket.timed++;
  }
  if (row.pressure == null) {
    bucket.unknown++;
    if (row.mistake) bucket.errorsUnknown++;
  } else if (row.pressure) {
    bucket.pressure++;
    if (row.mistake != null) bucket.checkedPressure++;
    if (row.mistake) bucket.errorsPressure++;
  } else {
    bucket.normal++;
    if (row.mistake != null) bucket.checkedNormal++;
    if (row.mistake) bucket.errorsNormal++;
  }
}

// Compare only available measurements. A missing clock is not evidence that
// the clock in another copy is wrong. Conflicts affect the move with the
// disputed clock and the next move of the same player.
function disputed(values) {
  const known = values.filter(v => v != null);
  return known.length > 1 && known.some(v => v !== known[0]);
}

function selectClocks(versions) {
  // Prefer complete clocks, then usable time data and evaluated moves.
  // Stable tie-breaks keep the result independent of directory and DB order.
  versions.sort((a, b) => b.clocks - a.clocks || b.timed - a.timed ||
    b.rated - a.rated || a.key.localeCompare(b.key));
  const primary = versions[0];
  const controlConflict = disputed(versions.map(v => v.control));
  for (const [i, row] of primary.rows.entries()) {
    const copies = versions.map(v => v.rows[i]);
    const before = disputed(copies.map(r => r.previous));
    const after = disputed(copies.map(r => r.clock));
    const spent = disputed(copies.map(r => r.spent));
    if (!before && !after && !spent && !controlConflict) continue;
    if (before) row.previous = null;
    if (after) row.clock = null;
    if (controlConflict) {
      row.control = '';
      row.threshold = undefined;
      row.speed = undefined;
    }
    row.pressure = null;
    row.spent = null;
    row.source = '';
    row.conflict = true;
  }
  return primary;
}


export function timeProfile(repertoire) {
  const versions = new Map();
  function add(game, id, source, white) {
    const nodes = game.mainline();
    if (!nodes.some(node => node.clock || node.emt)) return;
    const side = white ? "Weiß" : "Schwarz";
    const rows = clockRows(game, nodes, repertoire, side).filter(row => row.side === side);
    const title = [game.headers.White, game.headers.Black].join(" – ") + " · " + (game.headers.Date || "?");
    const control = timeControl(game.headers.TimeControl, nodes.map(n => seconds(n.clock)), game.startFen === chess.START_FEN);
    const copies = versions.get(id) ?? [];
    copies.push({
      key: createHash("sha256").update(JSON.stringify([source, title, rows])).digest("hex"),
      title, source, rows, nodes,
      clocks: rows.filter(r => r.clock != null).length,
      timed: rows.filter(r => r.spent != null).length,
      rated: rows.filter(r => r.mistake != null).length,
      control: control ? JSON.stringify(control.periods) : null,
    });
    versions.set(id, copies);
  }

  function report() {
    const summary = emptyBucket();
    const phases = {};
    const entries = [];
    let conflicts = 0, duplicates = 0;
    for (const [id, copies] of versions) {
      duplicates += copies.length - 1;
      const { rows, nodes, title, source } = selectClocks(copies);
      for (const row of rows) {
        if (row.conflict) conflicts++;
        addRow(summary, row);
        phases[row.phase] ??= emptyBucket();
        addRow(phases[row.phase], row);
        if (row.pressure || row.mistake || row.conflict) {
          const node = nodes[row.ply - 1];
          entries.push({ ...row, title, source, id, san: node.san, beforeFen: node.parent.fen, afterFen: node.fen });
        }
      }
    }
    return { summary, phases, entries, conflicts, duplicates, games: versions.size };
  }
  return { add, report };
}
