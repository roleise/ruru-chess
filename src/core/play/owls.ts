/**
 * The owls: twenty opponents, each with its own taste, its own small opening repertoire and a measured rating, from a
 * chick to the engine without limits. Also Leela, Maia-1 and the bot with the user's own settings.
 *
 * With the "Human play" pack the first ones play the moves of people of their rating (`human`); without it, and above
 * that level, Stockfish at a limited strength. Both are tuned to the same rating.
 * The ids of the ten older bots stay, so that saved results and tournaments go on.
 */
import type { BotRecord, BotSpec } from './bots.ts';

export const OWLS: BotSpec[] = [
  {
    id: 'chick',
    name: ['Pip', 'Pip'],
    blurb: ['Μόλις βγήκε από το αυγό', 'Fresh out of the egg'],
    elo: 600,
    human: { elo: 800, temperature: 3.2 },
    strength: { skill: 0 },
    window: 0,
    blunder: 0.33,
    pace: { avg: 1200, min: 400, max: 3500, depth: 0.4 },
    openings: {
      white: ['e4 e5 Nc3', 'e4 c5 a3', 'd4 d5 a3', 'h4 e5 a4', 'a4 e5 h4', 'e3 e5 d3', 'Nc3 d5 e3'],
      black: ['e4 e5 Nf3 d6', 'e4 a6', 'd4 d5 c4 a6', 'd4 h6', 'c4 e5', 'Nf3 d5'],
    },
    says: {
      hi: ['Ποιο είναι το άλογο;', 'Which one is the horse?'],
      won: ['Κέρδισα; Πώς;', 'I won? How?'],
      lost: ['Ωραίο ήταν! Πάλι;', 'That was fun! Again?'],
    },
  },
  {
    id: 'mimic',
    name: ['Mimi', 'Mimi'],
    blurb: ['Αντιγράφει ό,τι παίζεις', 'Copies whatever you play'],
    elo: 700,
    taste: { mirror: 2 },
    human: { elo: 800, temperature: 2.5 },
    strength: { skill: 0 },
    window: 80,
    blunder: 0.235,
    pace: { avg: 1000, min: 400, max: 3000, depth: 0.3 },
    openings: {
      white: ['e4 e5 Nf3 Nf6 Nc3 Nc6 Bb5 Bb4', 'e4 e5 Nf3 Nc6 Nc3', 'e4 c5 c4', 'd4 d5 Nf3 Nf6 Bf4 Bf5 e3 e6', 'd4 Nf6 Nf3 e6 e3', 'd4 Nf6 Nf3 g6 g3 Bg7 Bg2', 'c4 c5 Nc3 Nc6 g3 g6 Bg2 Bg7'],
      black: [
        'e4 e5 Nf3 Nf6 Nc3 Nc6 Bb5 Bb4 O-O O-O d3 d6',
        // the old trap for those who copy: 4... Nf6 loses the queen, and now and then she plays it
        'e4 e5 Nf3 Nf6 Nxe5 Nxe4 Qe2 Nf6', 'e4 e5 Nf3 Nf6 Nxe5 Nxe4 Qe2 Qe7 Qxe4 d6',
        'e4 e5 Bc4 Bc5 Nc3 Nc6', 'e4 e5 Nc3 Nc6 g3 g6 Bg2 Bg7', 'e4 e5 d3 d6', 'd4 d5 c4 c5', 'd4 d5 Nf3 Nf6 Bf4 Bf5 e3 e6', 'd4 d5 Nc3 Nc6', 'd4 d5 e3 e6',
        'c4 c5 Nc3 Nc6 g3 g6 Bg2 Bg7', 'c4 c5 Nf3 Nf6', 'Nf3 Nf6 g3 g6 Bg2 Bg7 O-O O-O', 'Nf3 Nf6 c4 c5', 'f4 f5', 'b3 b6 Bb2 Bb7', 'g3 g6 Bg2 Bg7', 'Nc3 Nc6', 'e3 e6', 'd3 d6', 'c3 c6', 'a3 a6', 'h3 h6',
      ],
    },
    says: {
      hi: ['Ό,τι κάνεις, κάνω!', 'Whatever you do, I do!'],
      won: ['Από σένα τα έμαθα όλα!', 'I learned it all from you!'],
      lost: ['Αυτό δεν πρόλαβα να το αντιγράψω.', 'I didn’t get to copy that one.'],
    },
  },
  {
    id: 'beginner',
    name: ['Lulu', 'Lulu'],
    blurb: ['Βγάζει πρώτα τη βασίλισσα', 'Brings the queen out first'],
    elo: 800,
    taste: { queen: 0.9, check: 0.5 },
    human: { elo: 800, temperature: 2 },
    strength: { skill: 0 },
    window: 60,
    blunder: 0.2,
    pace: { avg: 1100, min: 400, max: 3500, depth: 0.5 },
    openings: {
      white: ['e4 e5 Qh5 Nc6 Bc4', 'e4 e5 Qf3 Nc6 Bc4', 'e4 c5 Qf3 Nc6 Bc4', 'e4 e6 Qf3 d5 exd5', 'e4 d5 exd5 Qxd5 Qf3', 'e4 c6 Qf3 d5 Nc3'],
      black: ['e4 e5 Nf3 Qf6 Bc4 Bc5', 'e4 d5 exd5 Qxd5 Nc3 Qa5', 'e4 e5 Bc4 Qg5', 'd4 d5 c4 Qd6', 'd4 d5 Nf3 Qd6', 'c4 e5 Nc3 Qf6', 'Nf3 d5 d4 Qd6'],
    },
    says: {
      hi: ['Η βασίλισσά μου ξεκινά πρώτη!', 'My queen goes first!'],
      won: ['Το ήξερα, η βασίλισσα κάνει τα πάντα!', 'I knew it, the queen does it all!'],
      lost: ['Μου την πήρες…', 'You took her…'],
    },
  },
  {
    id: 'kid',
    name: ['Bruno', 'Bruno'],
    blurb: ['Τρώει ό,τι βρει μπροστά του', 'Eats everything in sight'],
    elo: 950,
    taste: { capture: 1 },
    human: { elo: 1000, temperature: 1.7 },
    strength: { skill: 0 },
    window: 70,
    blunder: 0.135,
    pace: { avg: 900, min: 350, max: 3000, depth: 0.4 },
    openings: {
      white: ['e4 e5 d4 exd4 Qxd4 Nc6 Qe3', 'e4 e5 Nf3 Nc6 d4 exd4 Nxd4', 'e4 d5 exd5 Qxd5 Nc3', 'e4 c5 d4 cxd4 Qxd4 Nc6 Qe3', 'e4 e6 d4 d5 exd5 exd5', 'e4 c6 d4 d5 exd5 cxd5'],
      black: ['e4 d5 exd5 Qxd5 Nc3 Qe6', 'e4 e5 Nf3 Nf6 Nxe5 Nxe4', 'e4 e5 f4 exf4 Nf3', 'e4 e5 d4 exd4 Qxd4 Nc6', 'd4 d5 c4 dxc4 e3 b5', 'd4 c5 dxc5 e6', 'c4 d5 cxd5 Qxd5', 'Nf3 d5 c4 dxc4'],
    },
    says: {
      hi: ['Πεινάω! Τι έχεις για μένα;', 'I’m hungry! What have you got?'],
      won: ['Νόστιμο!', 'Delicious!'],
      lost: ['Έφαγα πολύ…', 'I ate too much…'],
    },
  },
  {
    id: 'knight',
    name: ['Olive', 'Olive'],
    blurb: ['Αγαπά τα άλογα και τα πιρούνια', 'Loves knights and forks'],
    elo: 1100,
    taste: { knight: 0.7, check: 0.2 },
    human: { elo: 1000, temperature: 1.3 },
    strength: { skill: 0 },
    window: 70,
    blunder: 0.075,
    pace: { avg: 1500, min: 500, max: 4500, depth: 0.8 },
    openings: {
      white: ['e4 e5 Nf3 Nc6 Nc3 Nf6 d4 exd4 Nxd4', 'e4 e5 Nc3 Nf6 Nf3 Nc6', 'e4 c5 Nc3 Nc6 Nf3', 'e4 e6 Nc3 d5 Nf3', 'e4 c6 Nc3 d5 Nf3', 'Nf3 d5 Nc3 Nf6', 'e4 d5 exd5 Qxd5 Nc3'],
      black: ['e4 Nf6 e5 Nd5 d4 d6', 'e4 Nf6 Nc3 d5', 'e4 e5 Nf3 Nc6 Bc4 Nd4', 'd4 Nf6 c4 Nc6 Nf3 e6', 'd4 Nf6 Nf3 Nc6', 'c4 Nf6 Nc3 Nc6', 'Nf3 Nc6'],
    },
    says: {
      hi: ['Πρόσεχε τα άλογά μου!', 'Watch out for my knights!'],
      won: ['Πιρούνι και τέλος!', 'Fork, and done!'],
      lost: ['Το άλογό μου έχασε τον δρόμο.', 'My knight lost its way.'],
    },
  },
  {
    id: 'cafe',
    name: ['Rocky', 'Rocky'],
    blurb: ['Ορμά με τα πιόνια, γρήγορα', 'Charges with pawns, fast'],
    elo: 1250,
    taste: { storm: 0.8, attack: 0.3 },
    human: { elo: 1250, temperature: 1 },
    strength: { skill: 0 },
    window: 70,
    blunder: 0.02,
    pace: { avg: 700, min: 300, max: 2000, depth: 0.3 },
    openings: {
      white: ['e4 c6 d4 d5 e5 Bf5 h4 h5', 'e4 g6 d4 Bg7 h4', 'e4 c5 Nc3 Nc6 f4 g6 Nf3', 'e4 e5 Nc3 Nf6 f4 d5', 'e4 e5 Nc3 Nc6 f4', 'e4 e6 d4 d5 e5 c5 f4', 'e4 d6 d4 Nf6 Nc3 g6 f4'],
      black: ['e4 g6 d4 Bg7 Nc3 a6', 'e4 g6 d4 Bg7 Nf3 d6', 'd4 f5 c4 Nf6 Nc3 g6', 'd4 f5 Nf3 Nf6 g3 g6', 'c4 f5 Nc3 Nf6', 'Nf3 f5'],
    },
    says: {
      hi: ['Εμπρός, πιόνια!', 'Forward, pawns!'],
      won: ['Σε πήρε το κύμα!', 'The wave took you!'],
      lost: ['Ξέχασα τον βασιλιά πίσω…', 'I left my king behind…'],
    },
  },
  {
    id: 'student',
    name: ['Fern', 'Fern'],
    blurb: ['Παίζει όπως λέει το βιβλίο', 'Plays by the book'],
    elo: 1400,
    taste: { castle: 1 },
    human: { elo: 1500, temperature: 0.75 },
    strength: { elo: 1400 },
    window: 50,
    blunder: 0,
    pace: { avg: 2200, min: 600, max: 7000, depth: 1.1 },
    openings: {
      white: ['e4 e5 Nf3 Nc6 Bc4 Bc5 c3 Nf6 d3', 'e4 e5 Nf3 Nc6 Bc4 Nf6 d3 Bc5 O-O', 'e4 e5 Nf3 d6 d4 exd4 Nxd4', 'e4 c5 Nf3 d6 d4 cxd4 Nxd4 Nf6 Nc3', 'e4 c5 Nf3 Nc6 d4 cxd4 Nxd4 Nf6 Nc3', 'e4 e6 d4 d5 Nc3 Nf6 Bg5', 'e4 c6 d4 d5 Nc3 dxe4 Nxe4', 'e4 d5 exd5 Qxd5 Nc3 Qa5 d4'],
      black: ['e4 e5 Nf3 Nc6 Bc4 Bc5 c3 Nf6', 'e4 e5 Nf3 Nc6 Bb5 a6 Ba4 Nf6 O-O Be7', 'e4 e5 Nf3 Nc6 d4 exd4 Nxd4 Nf6', 'd4 d5 c4 e6 Nc3 Nf6 Nf3 Be7', 'd4 d5 Nf3 Nf6 c4 e6', 'd4 d5 Bf4 Nf6 e3 e6', 'c4 e5 Nc3 Nf6 Nf3 Nc6', 'Nf3 d5 g3 Nf6'],
    },
    says: {
      hi: ['Κεφάλαιο ένα: το κέντρο.', 'Chapter one: the centre.'],
      won: ['Το διάβασμα αξίζει!', 'Studying pays off!'],
      lost: ['Αυτό δεν το έγραφε το βιβλίο.', 'That wasn’t in the book.'],
    },
  },
  {
    id: 'club',
    name: ['Hugo', 'Hugo'],
    blurb: ['Ήρεμη δύναμη, γερή άμυνα', 'Calm, with a firm defence'],
    elo: 1550,
    taste: { castle: 0.6, trade: 0.3, storm: -0.4 },
    human: { elo: 1800, temperature: 0.65 },
    strength: { elo: 1550 },
    window: 50,
    blunder: 0,
    pace: { avg: 2800, min: 800, max: 8000, depth: 1.2 },
    openings: {
      white: ['d4 d5 Bf4 Nf6 e3 c5 c3 Nc6 Nd2', 'd4 d5 Bf4 c5 e3 Nc6 c3', 'd4 Nf6 Bf4 e6 e3 c5 c3', 'd4 Nf6 Bf4 g6 Nf3 Bg7 e3 O-O Be2', 'd4 e6 Bf4 d5 e3', 'd4 f5 Bf4 Nf6 e3', 'd4 d6 Bf4 Nf6 Nf3'],
      black: ['e4 c6 d4 d5 Nc3 dxe4 Nxe4 Bf5 Ng3 Bg6', 'e4 c6 d4 d5 e5 Bf5 Nf3 e6', 'e4 c6 d4 d5 exd5 cxd5 Bd3 Nc6', 'e4 c6 Nf3 d5 Nc3 Bg4', 'd4 d5 c4 c6 Nf3 Nf6 Nc3 e6', 'd4 d5 Bf4 c6 e3 Bf5', 'd4 d5 Nf3 Nf6 c4 c6', 'c4 c6 e4 d5', 'Nf3 d5 g3 c6'],
    },
    says: {
      hi: ['Χωρίς βιασύνη.', 'No hurry.'],
      won: ['Αργά αλλά σταθερά.', 'Slowly but surely.'],
      lost: ['Βρήκες τη ρωγμή. Μπράβο.', 'You found the crack. Well done.'],
    },
  },
  {
    id: 'sprinter',
    name: ['Zip', 'Zip'],
    blurb: ['Παίζει αμέσως, χωρίς δεύτερη σκέψη', 'Moves at once, no second thoughts'],
    elo: 1625,
    taste: { check: 0.4, capture: 0.2 },
    human: { elo: 2000, temperature: 0.8, guard: 300 },
    strength: { elo: 1625 },
    window: 50,
    blunder: 0,
    pace: { avg: 350, min: 200, max: 800, depth: 0.1 },
    openings: {
      white: ['b3 e5 Bb2 Nc6 e3 Nf6 Bb5 d6 Ne2', 'b3 e5 Bb2 d6 e3 Nf6 c4', 'b3 d5 Bb2 Nf6 e3 e6 f4', 'b3 d5 Bb2 c5 e3 Nc6 Bb5', 'b3 Nf6 Bb2 g6 e4 d6 g3 Bg7 Bg2 O-O Ne2', 'b3 Nf6 Bb2 e6 e3 d5 f4', 'b3 c5 Bb2 Nc6 c4', 'b3 b6 Bb2 Bb7 e3 e6 Nf3', 'b3 c6 Bb2 d5 e3', 'b3 f5 Bb2 Nf6 e3 e6 Nf3'],
      black: ['e4 b6 d4 Bb7 Nc3 e6 Nf3 Bb4 Bd3 Nf6', 'e4 b6 d4 Bb7 Bd3 e6 Nf3 c5 c3 Nf6', 'e4 b6 Nf3 Bb7 Nc3 e6', 'e4 b6 Bc4 e6', 'e4 b6 Nc3 Bb7', 'd4 e6 c4 b6 e4 Bb7', 'd4 e6 Nf3 b6', 'd4 e6 e4 b6', 'c4 b6 Nc3 Bb7 e4 e6', 'c4 b6 d4 e6 Nc3 Bb4', 'Nf3 b6 g3 Bb7 Bg2 Nf6 O-O e6', 'Nf3 b6 e4 Bb7 Nc3 e6', 'Nf3 b6 d4 Bb7'],
    },
    says: {
      hi: ['Έπαιξες; Έπαιξα!', 'You moved? So did I!'],
      won: ['Τελείωσε κιόλας;', 'Over already?'],
      lost: ['Βιάστηκα λιγάκι…', 'I rushed it a little…'],
    },
  },
  {
    id: 'attacker',
    name: ['Ziggy', 'Ziggy'],
    blurb: ['Δίνει πιόνια για επίθεση', 'Gives pawns for an attack'],
    elo: 1700,
    taste: { attack: 0.7, check: 0.6, storm: 0.2, trade: -0.6 },
    human: { elo: 2000, temperature: 0.8, guard: 220 },
    strength: { elo: 1700 },
    window: 70,
    blunder: 0,
    pace: { avg: 1500, min: 500, max: 6000, depth: 1 },
    openings: {
      white: ['e4 e5 f4 exf4 Nf3 g5 h4', 'e4 e5 f4 exf4 Nf3 d5 exd5', 'e4 e5 f4 d5 exd5 e4', 'e4 e5 f4 Bc5 Nf3', 'e4 c5 d4 cxd4 c3 dxc3 Nxc3 Nc6 Nf3', 'e4 e6 d4 d5 Nc3 Nf6 e5 Nfd7 f4', 'e4 c6 d4 d5 f3', 'e4 d5 exd5 Nf6 d4'],
      black: ['e4 e5 Nf3 Nc6 Bc4 Nf6 Ng5 d5 exd5 Na5', 'e4 e5 Nf3 Nc6 Bb5 f5 Nc3 fxe4', 'e4 e5 Nf3 Nc6 d4 exd4 Nxd4 Qh4', 'd4 Nf6 c4 e5 dxe5 Ng4', 'd4 Nf6 c4 c5 d5 b5 cxb5 a6', 'd4 Nf6 Nf3 c5 d5 b5', 'c4 e5 Nc3 f5', 'Nf3 d5 c4 d4'],
    },
    says: {
      hi: ['Ας ανάψουν φωτιές!', 'Let’s start a fire!'],
      won: ['Αυτό θα πει επίθεση!', 'That’s what I call an attack!'],
      lost: ['Κάηκα με τη φωτιά μου.', 'I got burnt by my own fire.'],
    },
  },
  {
    id: 'wall',
    name: ['Otto', 'Otto'],
    blurb: ['Κλείνει τη θέση και περιμένει', 'Closes the position and waits'],
    elo: 1850,
    taste: { capture: -0.5, pawn: 0.3, castle: 0.4 },
    human: { elo: 2000, temperature: 0.8, guard: 150 },
    strength: { elo: 1850 },
    window: 45,
    blunder: 0,
    pace: { avg: 3200, min: 900, max: 10000, depth: 1.3 },
    openings: {
      white: ['d4 d5 e3 Nf6 Bd3 c5 c3 Nc6 f4', 'd4 d5 e3 e6 Bd3 Nf6 f4', 'd4 Nf6 Nf3 e6 e3 b6 Bd3 Bb7 O-O', 'd4 Nf6 Nf3 g6 e3 Bg7 Be2 O-O O-O', 'd4 e6 Nf3 f5 e3', 'd4 f5 g3 Nf6 Bg2'],
      black: ['e4 e6 d4 d5 e5 c5 c3 Nc6 Nf3 Qb6', 'e4 e6 d4 d5 Nc3 Bb4 e5 c5 a3 Bxc3+ bxc3 Ne7', 'e4 e6 d4 d5 Nd2 Nf6 e5 Nfd7', 'e4 e6 d4 d5 exd5 exd5 Nf3 Nf6', 'e4 e6 d3 d5 Nd2 Nf6', 'd4 e6 c4 f5 g3 Nf6 Bg2 d5 Nf3 c6', 'd4 e6 Nf3 f5 g3 Nf6', 'c4 e6 Nc3 d5', 'Nf3 e6 g3 d5'],
    },
    says: {
      hi: ['Από εδώ δεν περνά κανείς.', 'Nobody gets through here.'],
      won: ['Ο τοίχος άντεξε.', 'The wall held.'],
      lost: ['Έσπασες τον τοίχο μου!', 'You broke my wall!'],
    },
  },
  {
    id: 'romantic',
    name: ['Romeo', 'Romeo'],
    blurb: ['Παίζει τα γκαμπί των παλιών καιρών', 'Plays the gambits of the old days'],
    elo: 1925,
    taste: { attack: 0.5, check: 0.4, trade: -0.5 },
    human: { elo: 2000, temperature: 0.8, guard: 125 },
    // (its taste costs a little: 1870 measured at 1925, 1979 at 1975)
    strength: { elo: 1950 },
    window: 45,
    blunder: 0,
    pace: { avg: 2400, min: 700, max: 9000, depth: 1.3 },
    openings: {
      white: ['e4 e5 Nf3 Nc6 Bc4 Bc5 b4 Bxb4 c3 Ba5 d4 exd4 O-O', 'e4 e5 Nf3 Nc6 Bc4 Bc5 b4 Bxb4 c3 Be7 d4', 'e4 e5 Nf3 Nc6 Bc4 Bc5 b4 Bb6 a4', 'e4 e5 Nf3 Nc6 Bc4 Nf6 d4 exd4 O-O', 'e4 e5 Nf3 Nf6 Bc4 Nxe4 Nc3 Nxc3 dxc3', 'e4 e5 Nf3 d6 d4 exd4 Bc4', 'e4 c5 b4 cxb4 a3 bxa3 Nxa3', 'e4 e6 d4 d5 e5 c5 c3 Nc6 Nf3 Qb6 Bd3', 'e4 c6 d4 d5 Nc3 dxe4 Bc4 Nf6 f3 exf3 Nxf3', 'e4 d5 d4 dxe4 Nc3 Nf6 f3 exf3 Nxf3', 'e4 d6 d4 Nf6 Nc3 g6 Bc4', 'e4 g6 d4 Bg7 Nf3 d6 Bc4', 'e4 Nf6 e5 Nd5 d4 d6 Nf3'],
      black: ['e4 e5 Nf3 Nc6 Bc4 Nf6 Ng5 Bc5', 'e4 e5 Nf3 Nc6 Bc4 Nf6 d3 Bc5', 'e4 e5 Nf3 Nc6 Bb5 Nd4 Nxd4 exd4', 'e4 e5 Nf3 Nc6 Nc3 Nf6 Bb5 Nd4', 'e4 e5 Nf3 Nc6 d4 exd4 Nxd4 Nf6', 'e4 e5 f4 d5 exd5 e4', 'e4 e5 Nc3 Nf6 f4 d5', 'e4 e5 d4 exd4 c3 d5', 'e4 e5 Bc4 Nf6 d3 Bc5', 'd4 d5 c4 e5 dxe5 d4 Nf3 Nc6 g3 Bg4', 'd4 d5 Nf3 Nc6 Bf4 Bg4', 'd4 d5 Bf4 Nf6 e3 c5', 'd4 d5 Nc3 Nf6 Bg5 Nbd7', 'c4 e5 Nc3 Nf6 Nf3 e4 Ng5 b5', 'c4 e5 g3 Nf6 Bg2 d5', 'Nf3 d5 d4 Nc6', 'Nf3 d5 g3 Nc6', 'Nf3 d5 c4 d4'],
    },
    says: {
      hi: ['Ένα πιόνι για σένα, με αγάπη.', 'A pawn for you, with love.'],
      won: ['Το πιόνι ήταν δώρο με παγίδα.', 'The pawn was a gift with a catch.'],
      lost: ['Τα έδωσα όλα για την επίθεση.', 'I gave it all for the attack.'],
    },
  },
  {
    id: 'solid',
    name: ['Selma', 'Selma'],
    blurb: ['Μαζεύει μικρά πλεονεκτήματα', 'Collects small advantages'],
    elo: 2000,
    taste: { castle: 0.6, trade: 0.4, check: -0.3 },
    human: { elo: 2000, temperature: 0.8, guard: 105 },
    strength: { elo: 2000 },
    window: 35,
    blunder: 0,
    pace: { avg: 3000, min: 900, max: 10000, depth: 1.4 },
    openings: {
      white: ['d4 d5 c4 e6 Nc3 Nf6 Bg5 Be7 e3 O-O Nf3', 'd4 d5 c4 e6 Nc3 Nf6 cxd5 exd5 Bg5 c6 e3', 'd4 d5 c4 c6 Nf3 Nf6 e3 Bf5 Nc3', 'd4 d5 c4 dxc4 e3 Nf6 Bxc4 e6 Nf3', 'd4 Nf6 c4 e6 Nf3 b6 g3 Bb7 Bg2', 'd4 Nf6 c4 e6 Nf3 d5 g3 Be7 Bg2', 'd4 Nf6 c4 g6 g3 Bg7 Bg2 O-O Nf3', 'd4 f5 g3 Nf6 Bg2 e6 Nf3'],
      black: ['e4 e5 Nf3 Nf6 Nxe5 d6 Nf3 Nxe4 d4 d5', 'e4 e5 Nf3 Nf6 d4 Nxe4 Bd3 d5', 'e4 e5 Nc3 Nf6 Nf3 Nc6', 'e4 e5 Bc4 Nf6 d3 Nc6', 'd4 d5 c4 e6 Nc3 Be7 Nf3 Nf6 Bg5 O-O e3 h6', 'd4 d5 c4 e6 Nf3 Nf6 g3 Be7', 'd4 d5 Nf3 Nf6 Bf4 c5', 'c4 e6 Nc3 d5 d4 Nf6', 'Nf3 d5 g3 Nf6 Bg2 e6'],
    },
    says: {
      hi: ['Μου αρκεί ένα μικρό λάθος.', 'One small mistake is enough for me.'],
      won: ['Λίγο λίγο γέμισε το καλάθι.', 'Little by little, the basket filled.'],
      lost: ['Δεν μου άφησες τίποτα.', 'You left me nothing.'],
    },
  },
  {
    id: 'endgame',
    name: ['Vesper', 'Vesper'],
    blurb: ['Αλλάζει βασίλισσες και κερδίζει στο φινάλε', 'Swaps queens and wins the endgame'],
    elo: 2150,
    taste: { trade: 1 },
    human: { elo: 2000, temperature: 0.8, guard: 80 },
    strength: { elo: 2150 },
    window: 35,
    blunder: 0,
    pace: { avg: 2600, min: 700, max: 10000, depth: 1.4 },
    openings: {
      white: ['e4 e5 Nf3 Nc6 Bb5 a6 Bxc6 dxc6 d4 exd4 Qxd4 Qxd4 Nxd4', 'e4 e5 Nf3 Nc6 Bb5 Nf6 O-O Nxe4 Re1 Nd6 Nxe5', 'e4 e5 Nf3 Nf6 Nxe5 d6 Nf3 Nxe4 Qe2 Qe7 d3', 'e4 c5 c3 d5 exd5 Qxd5 d4 cxd4 cxd4', 'e4 c5 c3 Nf6 e5 Nd5 d4 cxd4 Nf3', 'e4 e6 d4 d5 exd5 exd5 Nf3 Nf6', 'e4 c6 d4 d5 exd5 cxd5 Bd3 Nc6 c3', 'e4 d6 d4 e5 dxe5 dxe5 Qxd8+ Kxd8'],
      black: ['e4 e5 Nf3 Nc6 Bb5 Nf6 O-O Nxe4 d4 Nd6 Bxc6 dxc6 dxe5 Nf5 Qxd8+ Kxd8', 'e4 e5 Nf3 Nc6 Bc4 Nf6 d3 Be7', 'e4 e5 Nf3 Nc6 d4 exd4 Nxd4 Nf6 Nxc6 bxc6', 'd4 d5 c4 dxc4 Nf3 Nf6 e3 e6 Bxc4 c5', 'd4 d5 c4 dxc4 e4 e5', 'd4 d5 Nf3 Nf6 c4 dxc4', 'c4 e5 g3 Nf6 Bg2 d5 cxd5 Nxd5', 'Nf3 d5 g3 Nf6'],
    },
    says: {
      hi: ['Τα λέμε στο φινάλε.', 'See you in the endgame.'],
      won: ['Ένα πιόνι ήταν αρκετό.', 'One pawn was enough.'],
      lost: ['Καλό φινάλε, και δικό σου.', 'A fine endgame, and it’s yours.'],
    },
  },
  {
    id: 'expert',
    name: ['Nova', 'Nova'],
    blurb: ['Της αρέσουν οι μπλεγμένες θέσεις', 'Likes tangled positions'],
    elo: 2300,
    taste: { attack: 0.5, trade: -0.7, check: 0.3 },
    // (among human moves its style is worth more than its neighbours': 2466 measured with a guard of 76)
    human: { elo: 2000, temperature: 0.8, guard: 95 },
    // (2197 measured at 2300)
    strength: { elo: 2375 },
    window: 30,
    blunder: 0,
    pace: { avg: 2200, min: 500, max: 9000, depth: 1.6 },
    openings: {
      white: ['e4 c5 Nf3 d6 d4 cxd4 Nxd4 Nf6 Nc3 a6 Be3 e5 Nb3', 'e4 c5 Nf3 Nc6 d4 cxd4 Nxd4 g6 Nc3 Bg7 Be3 Nf6 Bc4', 'e4 c5 Nf3 e6 d4 cxd4 Nxd4 Nc6 Nc3 Qc7 Be3', 'e4 e5 Nf3 Nc6 d4 exd4 Nxd4 Nf6 Nxc6 bxc6 e5', 'e4 e6 d4 d5 Nc3 Nf6 e5 Nfd7 f4 c5 Nf3', 'e4 e6 d4 d5 Nc3 Bb4 e5 c5 a3 Bxc3+ bxc3', 'e4 c6 d4 d5 e5 Bf5 Nc3 e6 g4 Bg6 Nge2', 'e4 d6 d4 Nf6 Nc3 g6 Be3 Bg7 Qd2'],
      black: ['e4 c5 Nf3 d6 d4 cxd4 Nxd4 Nf6 Nc3 a6 Be3 e5', 'e4 c5 Nf3 d6 d4 cxd4 Nxd4 Nf6 Nc3 a6 Bg5 e6 f4 Be7', 'e4 c5 Nf3 d6 Bb5+ Bd7', 'e4 c5 c3 Nf6 e5 Nd5', 'e4 c5 Nc3 Nc6 g3 g6', 'd4 Nf6 c4 g6 Nc3 Bg7 e4 d6 Nf3 O-O Be2 e5', 'd4 Nf6 c4 g6 Nf3 Bg7 g3 O-O Bg2 d6', 'd4 Nf6 Nf3 g6 Bf4 Bg7', 'c4 c5 Nc3 g6 g3 Bg7', 'Nf3 c5 g3 g6 Bg2 Bg7'],
    },
    says: {
      hi: ['Ας το μπλέξουμε λίγο.', 'Let’s make it messy.'],
      won: ['Μέσα στο χάος βλέπω καθαρά.', 'In the chaos I see clearly.'],
      lost: ['Είδες πιο μακριά από μένα.', 'You saw further than me.'],
    },
  },
  {
    id: 'hunter',
    name: ['Argus', 'Argus'],
    blurb: ['Βλέπει κάθε σου λάθος', 'Sees every mistake you make'],
    elo: 2450,
    taste: { capture: 0.3, attack: 0.3 },
    human: { elo: 2000, temperature: 0.8, guard: 59 },
    // (measured: 2298 at 2450, 2557 at 2525, 2592 at 2600)
    strength: { elo: 2480 },
    window: 25,
    blunder: 0,
    pace: { avg: 2800, min: 700, max: 11000, depth: 1.7 },
    openings: {
      white: ['d4 Nf6 c4 e6 g3 d5 Bg2 Be7 Nf3 O-O O-O', 'd4 Nf6 c4 g6 Nc3 d5 cxd5 Nxd5 e4 Nxc3 bxc3 Bg7', 'd4 Nf6 c4 g6 Nc3 Bg7 e4 d6 f3 O-O Be3', 'd4 d5 c4 c6 Nf3 Nf6 Nc3 dxc4 a4 Bf5', 'd4 d5 c4 e6 Nc3 c6 e4 dxe4 Nxe4', 'd4 d5 c4 dxc4 e4 e5 Nf3', 'd4 Nf6 c4 c5 d5 e6 Nc3 exd5 cxd5'],
      black: ['e4 e5 Nf3 Nc6 Bb5 a6 Ba4 Nf6 O-O Nxe4 d4 b5', 'e4 e5 Nf3 Nc6 Bc4 Nf6 d3 Bc5', 'e4 e5 Nf3 Nc6 d4 exd4 Nxd4 Bc5', 'd4 Nf6 c4 g6 Nc3 d5 cxd5 Nxd5 e4 Nxc3 bxc3 Bg7', 'd4 Nf6 c4 g6 Nf3 Bg7 g3 O-O Bg2 d5', 'd4 Nf6 Nf3 g6 g3 Bg7', 'c4 e5 g3 Nf6 Bg2 d5', 'Nf3 Nf6 c4 g6'],
    },
    says: {
      hi: ['Σε παρακολουθώ.', 'I’m watching you.'],
      won: ['Το είδα τρεις κινήσεις πριν.', 'I saw it three moves ago.'],
      lost: ['Πώς μου ξέφυγε;', 'How did I miss that?'],
    },
  },
  {
    id: 'master',
    name: ['Saga', 'Saga'],
    blurb: ['Κάθε κίνηση έχει σχέδιο', 'Every move has a plan'],
    elo: 2600,
    taste: { castle: 0.3, trade: -0.2 },
    strength: { elo: 2600 },
    window: 20,
    blunder: 0,
    pace: { avg: 3400, min: 800, max: 12000, depth: 1.8 },
    openings: {
      white: ['c4 e5 Nc3 Nf6 Nf3 Nc6 g3 d5 cxd5 Nxd5 Bg2', 'c4 c5 Nf3 Nf6 Nc3 Nc6 g3 d5 cxd5 Nxd5', 'c4 Nf6 Nc3 e6 e4 d5 e5', 'c4 e6 Nf3 d5 g3 Nf6 Bg2 Be7 O-O', 'Nf3 d5 g3 Nf6 Bg2 c6 O-O Bg4 d3', 'Nf3 Nf6 c4 g6 Nc3 d5 cxd5 Nxd5', 'c4 g6 Nc3 Bg7 g3 e5 Bg2'],
      black: ['d4 Nf6 c4 e6 Nc3 Bb4 e3 O-O Bd3 d5 Nf3 c5', 'd4 Nf6 c4 e6 Nc3 Bb4 Qc2 O-O a3 Bxc3+ Qxc3 b6', 'd4 Nf6 c4 e6 Nf3 b6 g3 Ba6 b3 Bb4+', 'd4 Nf6 Nf3 e6 Bf4 c5 e3', 'e4 e5 Nf3 Nc6 Bb5 a6 Ba4 Nf6 O-O Be7 Re1 b5 Bb3 d6 c3 O-O', 'e4 e5 Nf3 Nc6 Bc4 Bc5 c3 Nf6 d3 d6', 'e4 e5 Nf3 Nc6 d4 exd4 Nxd4 Nf6 Nc3 Bb4', 'c4 e5 Nc3 Nf6 Nf3 Nc6 g3 d5', 'Nf3 d5 c4 e6'],
    },
    says: {
      hi: ['Κάθε παρτίδα είναι μια ιστορία.', 'Every game is a story.'],
      won: ['Κι έτσι τελειώνει η ιστορία.', 'And so the story ends.'],
      lost: ['Το τέλος το έγραψες εσύ.', 'You wrote the ending.'],
    },
  },
  {
    id: 'oracle',
    name: ['Glafka', 'Glafka'],
    blurb: ['Η κουκουβάγια της Αθηνάς', 'The owl of Athena'],
    elo: 2800,
    strength: { elo: 2800 },
    window: 0,
    blunder: 0,
    pace: { avg: 2800, min: 600, max: 12000, depth: 1.6 },
    openings: {
      white: ['e4 e5 Nf3 Nc6 Bb5 a6 Ba4 Nf6 O-O Be7 Re1 b5 Bb3 O-O h3', 'e4 e5 Nf3 Nc6 Bb5 Nf6 d3 Bc5 c3', 'e4 c5 Nf3 d6 d4 cxd4 Nxd4 Nf6 Nc3 a6 Bg5 e6 f4', 'e4 c5 Nf3 Nc6 Bb5 g6 Bxc6', 'e4 e6 d4 d5 Nc3 Bb4 e5 c5 a3', 'e4 c6 d4 d5 e5 Bf5 Nf3 e6 Be2', 'd4 Nf6 c4 e6 Nc3 Bb4 Qc2', 'd4 d5 c4 c6 Nf3 Nf6 Nc3 e6 Bg5', 'd4 Nf6 c4 g6 Nc3 Bg7 e4 d6 Nf3 O-O Be2'],
      black: ['e4 e5 Nf3 Nc6 Bb5 a6 Ba4 Nf6 O-O Be7 Re1 b5 Bb3 O-O c3 d5', 'e4 e5 Nf3 Nc6 Bc4 Bc5 c3 Nf6 d3 a6', 'e4 c5 Nf3 Nc6 d4 cxd4 Nxd4 Nf6 Nc3 e5 Ndb5 d6', 'e4 c5 Nf3 Nc6 Bb5 g6', 'e4 c5 c3 d5 exd5 Qxd5', 'd4 Nf6 c4 e6 Nc3 Bb4 e3 O-O', 'd4 Nf6 c4 e6 Nf3 d5 Nc3 Bb4', 'd4 d5 c4 c6 Nf3 Nf6 Nc3 dxc4 a4 Bf5', 'c4 e5 Nc3 Nf6 g3 Bb4', 'Nf3 d5 d4 Nf6'],
    },
    says: {
      hi: ['Δείξε μου τι έμαθες.', 'Show me what you have learned.'],
      won: ['Η σοφία θέλει χρόνο.', 'Wisdom takes time.'],
      lost: ['Σήμερα έμαθα εγώ από σένα.', 'Today I learned from you.'],
    },
  },
  {
    id: 'north',
    name: ['Boreas', 'Boreas'],
    blurb: ['Ψυχρός υπολογισμός, κανένα έλεος', 'Cold calculation, no mercy'],
    elo: 3000,
    strength: { elo: 3000 },
    window: 0,
    blunder: 0,
    pace: { avg: 3200, min: 800, max: 12000, depth: 1.4 },
    openings: {
      white: ['d4 Nf6 c4 e6 g3 d5 Bg2 Be7 Nf3 O-O O-O dxc4 Qc2 a6 a4', 'd4 Nf6 c4 e6 g3 Bb4+ Bd2', 'd4 Nf6 c4 g6 Nf3 Bg7 g3 O-O Bg2 d5', 'd4 Nf6 c4 c5 Nf3 cxd4 Nxd4', 'd4 d5 c4 c6 Nc3 Nf6 e3 e6 Nf3 Nbd7 Qc2', 'd4 d5 c4 e6 Nf3 Nf6 g3 Be7 Bg2 O-O O-O', 'd4 d5 c4 dxc4 Nf3 Nf6 e3 e6 Bxc4 c5 O-O a6', 'd4 f5 g3 Nf6 Bg2 g6 Nf3 Bg7 O-O O-O c4', 'd4 d6 e4 Nf6 Nc3 g6 Nf3'],
      black: ['e4 e5 Nf3 Nf6 Nxe5 d6 Nf3 Nxe4 d4 d5 Bd3 Nc6 O-O Be7', 'e4 e5 Nf3 Nf6 d4 Nxe4 Bd3 d5 Nxe5 Nd7', 'e4 e5 Nf3 Nf6 Nc3 Nc6 Bb5 Nd4', 'e4 e5 Bc4 Nf6 d3 c6 Nf3 d5', 'e4 e5 Nc3 Nf6 Bc4 Nc6 d3 Na5', 'd4 Nf6 c4 e6 Nf3 d5 Nc3 Be7 Bf4 O-O e3 c5', 'd4 Nf6 c4 e6 g3 d5 Bg2 Be7 Nf3 O-O O-O dxc4', 'd4 Nf6 c4 e6 Nc3 Bb4 Nf3 O-O', 'd4 Nf6 c4 e6 Nc3 Bb4 e3 O-O Bd3 d5', 'd4 Nf6 Nf3 d5 Bf4 c5 e3 Nc6', 'c4 e5 Nc3 Nf6 Nf3 Nc6 g3 Bb4', 'c4 e5 g3 Nf6 Bg2 c6', 'Nf3 Nf6 c4 e6 g3 d5', 'Nf3 Nf6 g3 d5 Bg2 e6'],
    },
    says: {
      hi: ['Κάνει κρύο εδώ πάνω.', 'It’s cold up here.'],
      won: ['Πάγωσε η θέση σου.', 'Your position froze.'],
      lost: ['Έλιωσα. Σπάνιο πράγμα.', 'I melted. That’s rare.'],
    },
  },
  {
    id: 'full',
    name: ['Ruru', 'Ruru'],
    blurb: ['Η μηχανή χωρίς κανένα όριο', 'The engine with no limits'],
    elo: 3500,
    strength: {},
    movetime: 1500,
    window: 0,
    blunder: 0,
    pace: { avg: 1000, min: 400, max: 2500, depth: 0.4 },
    says: {
      hi: ['Έφτασες ως εδώ. Μπράβο.', 'You made it this far. Well done.'],
      won: ['Κανείς δεν με έχει νικήσει. Ακόμη.', 'Nobody has beaten me. Yet.'],
      lost: ['Αδύνατον! Πάμε ξανά.', 'Impossible! Again.'],
    },
  },
];

/** The owl with this id (`full` when there is none). */
export const owl = (id: string): BotSpec => OWLS.find((b) => b.id === id) ?? OWLS[OWLS.length - 1];

/**
 * The owl to suggest: the one after the strongest one beaten, but not one much weaker than the user (`elo`, 0 when
 * it is not known); then any left behind, and null when all are beaten.
 */
export function nextRival(stats: Record<string, BotRecord | undefined>, elo = 0): BotSpec | null {
  const beaten = (b: BotSpec) => (stats[b.id]?.w ?? 0) > 0;
  const next = Math.max(OWLS.findLastIndex(beaten) + 1, OWLS.indexOf(nearestOwl(elo)));
  return OWLS[next] ?? OWLS.find((b) => !beaten(b)) ?? null;
}

/** The owl whose rating is the closest. */
export const nearestOwl = (elo: number): BotSpec => OWLS.reduce((a, b) => (Math.abs(b.elo - elo) < Math.abs(a.elo - elo) ? b : a));

/** Leela (Lc0 with its network): a neural network that avoids settling for a draw. */
export const LEELA_BOT: BotSpec = {
  id: 'leela',
  kind: 'leela',
  name: ['Leela', 'Leela'],
  blurb: ['Νευρωνικό δίκτυο που παίζει πάντα για νίκη', 'A neural network that always plays to win'],
  elo: 2750,
  strength: {},
  nodes: 300,
  window: 0,
  blunder: 0,
  pace: { avg: 2800, min: 1000, max: 5000, depth: 0.5 },
  says: {
    hi: ['Ας δούμε τι έχει η θέση.', 'Let’s see what the position holds.'],
    won: ['Η πίεση απέδωσε.', 'The pressure paid off.'],
    lost: ['Καλή άμυνα και καλή επίθεση. Μπράβο.', 'Good defence and good attack. Well done.'],
  },
};

/** Maia-1 bot for a given rating (plays like a human at that Elo: same ideas, same mistakes). */
export function maiaBot(elo: number): BotSpec {
  return {
    id: `maia-${elo}`,
    kind: 'maia',
    maiaElo: elo,
    name: [`Maia ${elo}`, `Maia ${elo}`],
    blurb: ['Παίζει σαν άνθρωπος αυτού του επιπέδου', 'Plays like a human of this level'],
    elo,
    strength: {},
    window: 0,
    blunder: 0,
    pace: { avg: 1800, min: 500, max: 6000, depth: 1 },
    says: {
      hi: ['Καλή παρτίδα!', 'Have a good game!'],
      won: ['Ωραία παρτίδα, ευχαριστώ!', 'Nice game, thanks!'],
      lost: ['Μπράβο, έπαιξες καλύτερα.', 'Well played, you were better.'],
    },
  };
}

/** Share of random moves that brings the engine's lowest level down to a rating (measured: 1316 - 29.25p + 0.2p² with p in %). */
const slipsFor = (elo: number): number => (29.25 - Math.sqrt(29.25 ** 2 - 0.8 * (1316 - Math.max(400, Math.min(1316, elo))))) / 40;

/** Engine at the strength the user chose: a rating (from 600; Stockfish's own scale starts at 1320) or a level 0-20. */
export function customBot(strength: { elo?: number; skill?: number }, name: [string, string] = ['Δικές σου ρυθμίσεις', 'Custom settings']): BotSpec {
  const elo = strength.elo ?? 1300 + (strength.skill ?? 20) * 95;
  const below = strength.elo !== undefined && elo < 1320;
  return {
    id: 'custom',
    name,
    blurb: ['Διάλεξε μόνος σου τη δύναμη της μηχανής: Elo ή επίπεδο 0–20.', 'Choose the engine strength yourself: a rating or a level 0–20.'],
    elo,
    strength: below ? { skill: 0 } : strength,
    window: 0,
    blunder: below ? slipsFor(elo) : 0,
    says: { hi: ['Έτοιμη.', 'Ready.'], won: ['Αυτή τη φορά κέρδισα εγώ.', 'I won this time.'], lost: ['Μπράβο σου!', 'Well done!'] },
  };
}
