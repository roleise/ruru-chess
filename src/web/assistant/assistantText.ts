import { L } from '../i18n.ts';

const errors: Record<string, string> = {
  'Invalid request ID.': 'Μη έγκυρο αναγνωριστικό αιτήματος.',
  'Invalid JSON arguments.': 'Εισαγάγετε έγκυρο αντικείμενο JSON.',
  'Unknown private MCP tool.': 'Άγνωστο εργαλείο MCP.',
  'Invalid position.': 'Μη έγκυρη θέση.',
  'Invalid move.': 'Μη έγκυρη κίνηση.',
  'Invalid game.': 'Μη έγκυρη παρτίδα.',
  'Invalid comparison.': 'Μη έγκυρη σύγκριση.',
  'Invalid database game.': 'Μη έγκυρη παρτίδα της βάσης.',
  'Invalid reference.': 'Μη έγκυρη παρτίδα αναφοράς.',
  'Game over.': 'Η παρτίδα έχει τελειώσει.',
  'No legal move.': 'Δεν υπάρχει νόμιμη κίνηση.',
  'No analysis board is open.': 'Δεν υπάρχει ανοιχτή σκακιέρα ανάλυσης.',
  'No analysis board is available.': 'Δεν υπάρχει διαθέσιμη σκακιέρα ανάλυσης.',
  'Database unavailable.': 'Η βάση δεν είναι διαθέσιμη.',
  'The position has changed.': 'Η θέση έχει αλλάξει.',
  'Recalculate the replies before saving.': 'Υπολογίστε ξανά τις απαντήσεις πριν από την αποθήκευση.',
  'The board has changed.': 'Η σκακιέρα έχει αλλάξει.',
  'The board has changed. Select it again.': 'Η σκακιέρα έχει αλλάξει. Επιλέξτε την ξανά.',
  'The selected board has changed. Select it again.': 'Η σκακιέρα έχει αλλάξει. Επιλέξτε την ξανά.',
  'The game has changed.': 'Η παρτίδα έχει αλλάξει.',
  'The selected reply ends the game.': 'Η επιλεγμένη απάντηση ολοκληρώνει την παρτίδα.',
  'The game has changed. Search again.': 'Η παρτίδα έχει αλλάξει. Επαναλάβετε την αναζήτηση.',
  'The game has changed during analysis.': 'Η παρτίδα άλλαξε κατά την ανάλυση.',
  'The source game or database has changed. Check the selection.': 'Η αρχική παρτίδα ή η βάση έχει αλλάξει. Ελέγξτε την επιλογή.',
  'The profile has changed.': 'Το προφίλ έχει αλλάξει.',
  'The board evidence job has changed.': 'Ο έλεγχος έχει αλλάξει. Φόρτωσε ξανά το προφίλ.',
  'The board evidence selection has changed. Check the games before restarting.': 'Η επιλογή θέσεων έχει αλλάξει. Έλεγξε τις παρτίδες πριν ξεκινήσεις ξανά.',
  'Stockfish has changed. Start a new board evidence check.': 'Η έκδοση του Stockfish έχει αλλάξει. Ξεκίνησε νέο έλεγχο θέσεων.',
  'Invalid variation checkpoint.': 'Η θέση ελέγχου δεν ταιριάζει με τη βαριάντα.',
  'The collection changed.': 'Η συλλογή έχει αλλάξει.',
  'The training card has changed.': 'Η κάρτα προπόνησης έχει αλλάξει.',
  'The exercise has expired.': 'Η άσκηση έχει λήξει.',
  'The analysis queue has changed.': 'Η ουρά ανάλυσης έχει αλλάξει.',
  'The queue is not paused.': 'Η ουρά δεν είναι σε παύση.',
  'The game is unavailable.': 'Η παρτίδα δεν είναι διαθέσιμη.',
  'The game cannot be analysed.': 'Η παρτίδα δεν μπορεί να αναλυθεί.',
  'Select between 1 and 100 games.': 'Επιλέξτε από 1 έως 100 παρτίδες.',
  'Finish the existing queue first.': 'Ολοκληρώστε πρώτα την τρέχουσα ουρά.',
  'Standard chess required.': 'Απαιτείται παρτίδα κλασικού σκακιού.',
  'Start a new training round.': 'Ξεκινήστε νέο γύρο προπόνησης.',
  'Start a new memory round.': 'Ξεκινήστε νέο γύρο μνήμης.',
  'Select a training card.': 'Επιλέξτε κάρτα προπόνησης.',
  'Select game positions.': 'Επιλέξτε θέσεις της παρτίδας.',
  'No complete mating line found.': 'Δεν βρέθηκε πλήρης συνέχεια ματ.',
  'No verified missed chance.': 'Δεν τεκμηριώθηκε χαμένη ευκαιρία.',
  'The game has ended or the board has changed.': 'Η παρτίδα τελείωσε ή η σκακιέρα έχει αλλάξει.',
  'Request a new hint.': 'Ζητήστε νέα υπόδειξη.',
  'Please return to the last move of the game.': 'Επιστρέψτε στην τελευταία κίνηση της παρτίδας.',
  'The position has changed. Reload the game.': 'Η θέση έχει αλλάξει. Φορτώστε ξανά την παρτίδα.',
  'Choose two different moves.': 'Επιλέξτε δύο διαφορετικές κινήσεις.',
  'Invalid candidate for this position.': 'Μη έγκυρη υποψήφια κίνηση για αυτή τη θέση.',
  'Board verification failed.': 'Ο έλεγχος της θέσης απέτυχε.',
  'Unsupported game.': 'Η παρτίδα δεν υποστηρίζεται.',
  'Game not found.': 'Η παρτίδα δεν βρέθηκε.',
  'Invalid analysis ID.': 'Μη έγκυρο αναγνωριστικό ανάλυσης.',
  'Training unavailable.': 'Η προπόνηση δεν είναι διαθέσιμη.',
  'Missing training card.': 'Λείπει η κάρτα προπόνησης.',
  'Invalid player names.': 'Μη έγκυρα ονόματα παικτών.',
  'Invalid board evidence.': 'Μη έγκυρη τεκμηρίωση θέσης.',
  'Board mismatch.': 'Η θέση στη σκακιέρα διαφέρει.',
  'The analysis or destination has changed.': 'Η ανάλυση ή ο προορισμός έχει αλλάξει.',
  'The saved game differs from the analysis.': 'Η αποθηκευμένη παρτίδα διαφέρει από την ανάλυση.',
  'Please confirm saving again.': 'Επιβεβαιώστε ξανά την αποθήκευση.',
  'Request failed.': 'Το αίτημα απέτυχε.',
  'Please reload the personal opening book.': 'Φορτώστε ξανά το προσωπικό βιβλίο ανοιγμάτων.',
};

export function assistantError(error: unknown) {
  const text = error instanceof Error ? error.message : String(error);
  if (errors[text]) return L(errors[text], text);
  if (text === 'Failed to fetch') return L('Η σύνδεση με το Ruru διακόπηκε.', 'Connection to Ruru lost.');
  return text;
}

export function stageName(stage: string) {
  switch (stage) {
    case 'Stockfish': return 'Stockfish';
    case 'Toby': return 'Toby · ' + L('Κρίσιμες στιγμές', 'Critical moments');
    case 'Vertiefung': return L('Βαθύτερη ανάλυση', 'Deeper search');
    case 'Taktikprüfung': return L('Τακτικός έλεγχος', 'Tactical check');
    case 'Alternativenvergleich': return L('Σύγκριση εναλλακτικών', 'Alternative comparison');
    case 'Brettbefunde': return L('Ελεγμένα στοιχεία σκακιέρας', 'Verified board facts');
    case 'Qwen': return L('Σχόλια', 'Comments') + ' · Qwen';
    default: return L('Προετοιμασία', 'Preparing');
  }
}
