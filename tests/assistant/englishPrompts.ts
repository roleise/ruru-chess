/**
 * What people may write to the Ruru Assistant in English: short, polite, lazy, with typing errors.
 * `need`: for every list, one of its tools is enough. `before`: the conversation so far, the Assistant's answer last.
 */
export const ENGLISH_PROMPTS: ReadonlyArray<{ need: string[][]; before?: string[]; texts: string[] }> = [
  {
    need: [['board_controls']],
    texts: [
      'flip board', 'turn the board around', 'rotate the board please', "show me the board from Black's side", 'put black at the bottom',
      "I want to see it from white's perspective", 'hide the notation', 'only show the board', 'make the board bigger', 'the board is too small',
      'shrink the board a bit', 'put the moves under the board', 'two column layout', 'full layout', 'turn on the engine', 'engine off',
      'close the engine panel', 'stop the engine', 'open the reference panel', 'hide the player names', 'show the header again', 'copy fen',
      'copy PGN to clipboard', 'give me the fen', 'hide the eval graph', 'turn off the engine arrows', 'show clock times',
      'hide the evaluations in the notation', 'run a full analysis of this game', 'start full game analysis', 'stop listening', 'mute the microphone',
      'put this video next to the board https://youtu.be/dQw4w9WgXcQ', 'close the video', 'open the pdf panel', 'go to page 45 of the pdf',
      'search for Lucena in the book', 'next page', 'show the symbols panel', 'swap sides', 'maximize the board', 'moves below', 'view from black',
      'other side', 'enlarge board', 'I cant see the moves', 'close all panels', 'toggle engine', 'show evaluation bar', 'where is the engine',
      'copy position', 'export the pgn', 'hide everything except the board', 'reset the layout', 'show the clocks',
      'watch https://www.twitch.tv/chess next to the board', 'zoom the board', 'black at bottom pls',
    ],
  },
  {
    need: [['board_navigate']],
    texts: [
      'go to move 20', 'jump to move 15 for black', 'go to the start', 'back to the starting position', 'take me to the end of the game', 'next',
      'next move', 'previous move', 'back', 'forward 5', 'go back two moves', 'show me the position after move 10', 'move 12', 'last position',
      'go to the critical moment on move 23', 'rewind', 'one move back please', 'skip to the endgame', 'start', 'end', 'move 7', 'go 3 plies back',
      'show the final position', 'next one', 'go to where the queens were traded', 'jump to the middle of the game', 'position before the blunder',
    ],
  },
  {
    need: [['board_play_moves']],
    texts: [
      'play the Najdorf', 'put the Ruy Lopez main line on the board', 'show me the Italian Game on the board', 'play 1.e4 e5 2.Nf3 and stop',
      'add a variation with Bc4', 'what if I play Nxe5 here, add it as a line', 'enter these moves: d4 d5 c4 e6',
      'show the main line of the Caro-Kann', 'play e4 and explain the plan', 'add Nf3 as a sideline', 'let me see the Marshall Attack', 'castle',
      'take the pawn on d5', 'knight takes e5 then rook e1', 'put the kings gambit on the board', 'demonstrate the smothered mate pattern',
      'show the first 8 moves of the Grünfeld', 'make the move', 'now black replies d5', 'play it on the board', 'line: 5...Nxd5 6.Nxf7',
    ],
  },
  {
    need: [['board_annotate']],
    texts: [
      'add a comment: white is better', 'write "critical moment" here', 'mark it with !?', 'this was a blunder, mark it',
      'give this move two question marks', 'remove the comment', 'delete my note on this move', 'append to the comment: time trouble',
      'put a question mark on the last move', 'annotate this move', 'note that I was low on time', 'mark this position as equal',
      'add an exclamation mark', 'comment: I panicked here', 'dubious move', 'interesting move, mark it', 'write that this loses a pawn',
      'label this position unclear', 'jot down: study this ending',
    ],
  },
  {
    need: [['board_draw_shapes']],
    texts: [
      'draw a green arrow from f3 to g5', 'highlight e5', 'circle the king on g8', 'mark the d5 square in red', 'remove all arrows',
      'clear the drawings', 'show with arrows where the knight can go', 'arrow e2 e4', 'color f7 and h7 red', 'highlight the weak squares',
      'erase the circles', 'arrow from c4 to f7', 'show the diagonal b1-h7', 'mark all the holes in black position', 'point to the weak pawn',
      'draw where the rook should go', 'no more arrows please',
    ],
  },
  {
    need: [['board_edit_game']],
    texts: [
      'set up a position: white king e1, rook a1, black king e8', 'load this FEN r1bqkb1r/pppp1ppp/2n2n2/4p3/2B1P3/5N2/PPPP1PPP/RNBQK2R w KQkq - 4 4',
      'load this pgn: 1. e4 e5 2. Nf3', 'r1bqkb1r/pppp1ppp/2n2n2/4p3/2B1P3/5N2/PPPP1PPP/RNBQK2R w KQkq - 4 4', 'delete this variation',
      'promote this line', 'make this the main line', 'undo that', 'undo', 'redo', "set white's name to Magnus", 'change the result to 1-0',
      'remove all comments', 'strip all variations', 'delete everything after this move', 'clear the board', 'empty board',
      'set up the Philidor position', 'put my Elo 1850 in the header', 'king and pawn versus king position please', 'remove the annotations',
      'delete the last move', 'cut the rest of the game', 'the event was the City Championship', 'white: Kg1 Qd1 Rf1, black: Kg8 Qd8, white to move',
      'set the starting position', 'fresh start', 'throw away this line', 'swap the main line with this one', 'fix the player names',
      'result was a draw', 'remove the last two moves', 'take that back', 'give white an extra rook', 'change side to move',
      'put a black knight on d4', 'delete all the clocks and evals',
    ],
  },
  {
    need: [['get_current_position', 'get_position_facts']],
    texts: [
      'whose move is it?', 'what pieces does white have?', 'is the queen hanging?', 'what is attacked here?', 'which of my pieces are undefended?',
      'what are the legal moves?', 'describe the position', "what's the material count?", 'explain the pawn structure', 'where are the weak squares?',
      'who is to move', 'can white still castle?', 'is my knight protected?', 'explain this game', 'what happened in this game?',
      'tell me about this game', 'what do you see on the board', 'how many pawns do I have', 'any hanging pieces?', 'where is the black king',
      'which squares does my bishop control', 'are my rooks connected', 'list the pieces', 'what was the last move', 'read me the position',
    ],
  },
  {
    need: [['verify_with_stockfish']],
    texts: [
      'what should I play?', 'best move', 'whats the best move here', 'is Nf5 good?', 'why is Bxh7 bad', "who's better?", 'eval', 'evaluate',
      "what's the eval", 'am I winning', 'can I win this?', 'is this a draw?', 'mate in how many?', 'is there a mate here', 'any tactics here?',
      'do I have a tactic', 'is there a fork', 'top 3 moves', 'show me 5 candidate moves', 'what happens if I take on e5', 'can I take the pawn',
      'is it safe to castle', 'should I trade queens', 'what was wrong with my last move', 'was that a mistake', 'how do I defend',
      'what is the threat', 'what does black want', 'hint please', 'give me a hint but not the answer', 'test me on this position',
      'quiz me on this position', 'what is the plan here?', "what's the idea of h4", 'how do I win this', 'is the sacrifice sound?',
      'did I miss something', 'was there a win', 'what now', 'help me here', 'what would you play', 'can black hold this endgame?',
      'explain this position to me', 'whats going on here', 'stockfish', 'analyze this position', 'analyse', 'why did he play that?',
      'is Rxe6 winning', 'e4?', 'thoughts?', 'any good moves?', "what's best for white", 'how should I continue', 'show me a good plan',
      'is black ok', 'is my attack working', 'what am I missing', 'is there anything better', 'what if I push h5', 'does Qxb2 lose', 'find the win',
      'give me the engine line', 'how bad is my position', 'who stands better and why', 'should I resign', 'can I sacrifice on h7', 'refute this',
      'is the pawn poisoned', 'mate in 3?', 'solve this', 'which piece should I move', 'where should my knight go',
      'do I need to worry about anything', 'next best move?', 'what is wrong with castling here', 'explain why the engine likes h4',
      'depth 30 please', 'winning or not?', 'verdict?',
    ],
  },
  {
    need: [['ask_leela_analysis', 'compare_moves_deep']],
    texts: [
      'what does Leela think', 'ask lc0', 'what does the neural net say', "leela's opinion", 'does leela agree', 'ask leela',
      'leela vs stockfish here', 'human-readable plan from the neural network', 'lc0 win draw loss',
    ],
  },
  {
    need: [['ask_maia_prediction']],
    texts: [
      'what would a 1500 play here', 'most human move', 'what would a club player do', 'what do players of my level play here',
      'would a 1200 find this move', 'what would a beginner play', 'what does maia play', 'what would someone rated 1100 do',
      'typical mistake at my level here?', 'how would a human play this', 'which move will my 1700 friend choose',
      'probability that a 1900 plays Rad1',
    ],
  },
  {
    need: [['compare_moves_deep']],
    texts: [
      'compare Nf3 and d4', 'Bd3 or Be2?', 'which is better, castling or h4', 'Nf3 vs Nc3', 'rank these moves: e4 d4 c4', 'should I play Rd1 or Re1',
      'difference between Nf3 and Ne2', 'a4 or h4', 'Rad1 vs Rfd1, which rook?', 'I am torn between Nd5 and Bg5', 'e5 or d5 or c5?',
      'is Qd2 better than Qe2',
    ],
  },
  {
    need: [['audit_game_report', 'board_controls']],
    texts: [
      'how did I play?', 'review my game', 'give me a report on this game', 'where did I go wrong', 'what was the turning point',
      'what was my accuracy', 'analyze this game', 'summary of this game', 'show me my mistakes in this game', 'when did I lose the advantage',
      'which phase was my worst', 'game review', 'find the critical moments', 'any blunders in this game?', 'rate my play', 'how good was this game',
      'coach me through this game', 'where did it all go wrong', 'my three worst moves', 'give me feedback on the game',
      'did I play the opening well', 'what can I learn from this game', 'check for blunders', 'average centipawn loss',
    ],
  },
  {
    need: [['analyze_last_game_blunder', 'open_game_from_db']],
    texts: [
      'what was my biggest mistake in my last game', 'why did I lose my last game', 'look at my last loss', 'check my last game',
      'analyze my last game', 'my latest win, where could it have gone wrong', 'go over my most recent game', 'show me the blunder in my last defeat',
      'how did I lose that last one', 'my last game please', 'the game I just played', 'what did I do wrong in the last game', 'latest loss',
    ],
  },
  {
    need: [['board_play_moves', 'lookup_opening']],
    texts: [
      'what is the Najdorf?', 'explain the London System', "what's ECO B90", 'ideas behind the Caro-Kann', 'how does the Berlin Defense go',
      'moves of the Queens Gambit', 'which opening is 1.b3', 'what comes after 1.e4 c6 2.d4', 'tell me about the Scandinavian', 'C42?',
      'is this the Dragon',
    ],
  },
  {
    need: [['query_opening_tree']],
    texts: [
      'what do people play here', 'what do masters play in this position', 'most popular moves here', 'opening stats for this position',
      'how does e4 score in my database', 'what do GMs play here', 'what is the most common reply', 'theory in this position',
      'how often is this played', 'is this still theory?', 'what does the database say', 'what is played most in this position',
      'stats for this move', 'has this been played before', 'main moves here in the database', 'reference moves', 'how do strong players continue',
      'success rate of d4 here', 'book moves?',
    ],
  },
  {
    need: [['find_gm_specialists']],
    texts: [
      'which grandmasters play this line', 'who are the experts in the Najdorf', 'which GMs should I follow for this opening',
      'top players of the Berlin', 'which grandmaster plays the Kings Indian a lot', 'who should I study for the Catalan',
      'name some specialists of the Winawer', 'GM games to learn this from',
    ],
  },
  {
    need: [['build_repertoire_preview']],
    texts: [
      'build me a repertoire with the Caro-Kann as black for 1700', 'I want something against the London', 'what should I play against e4',
      'make me an opening repertoire', 'repertoire for white, 1500, aggressive', 'prepare lines vs the Sicilian for me',
      'I need an opening against d4', 'suggest an opening for black', 'I want to learn the French as black',
      'create a repertoire file for the Scotch', 'what opening fits a 1400 attacking player', 'I need lines for black against 1.d4, 1600',
      'opening repertoire please', 'give me a simple system for white', 'put together a file on the Pirc for me', 'my son needs an easy opening, 900',
      'how do I meet the Trompowsky', 'plan my openings for white',
    ],
  },
  {
    need: [['find_repertoire_deviations']],
    texts: [
      'where did I leave my repertoire', 'did I follow my prep', 'compare my games with my repertoire', 'when do I go out of book',
      'which of my games left the repertoire', 'check my games against my prep file', 'when did I stop following my lines',
      'am I playing my repertoire correctly', 'where do I deviate',
    ],
  },
  {
    need: [['analyze_my_endgames', 'open_endgame_drill', 'start_training_session']],
    texts: [
      'what endgames am I bad at', 'my weakest endgames', 'endgame training from my games', 'help me with rook endgames',
      'practice rook and pawn endgames', 'I keep losing endgames', 'which endings should I study', 'do I play endgames badly',
      'I always mess up king and pawn endings', 'rook endings practice', 'where do I lose points in the endgame', 'endgame drills',
    ],
  },
  {
    need: [['list_databases']],
    texts: [
      'what databases do I have', 'list my databases', 'how many games do I have', 'show my databases', 'which is my biggest database',
      'what is in my library', 'databases', 'how big are my databases', 'where are my games stored',
    ],
  },
  {
    need: [['create_database']],
    texts: [
      'create a new database called Club', 'make a database named Openings', 'import this pgn into a new database', 'new database',
      'I need a database for my students', 'start a new collection called Endgames', 'add a db for the club', 'put these games in a new database',
      'make a folder for my tournament games',
    ],
  },
  {
    need: [['rename_database']],
    texts: [
      'rename Club to Team', 'change the name of the database Club', 'call the database Openings 2027 instead', 'rename it',
      'the database Test should be called Training', 'give the Club database a better name',
    ],
  },
  {
    need: [['delete_database_or_games']],
    texts: [
      'delete the database Club', 'delete game 5 from Club', 'remove games 3 to 7 from my database', 'get rid of the Club database',
      'erase this game from the database', 'trash the Test database', 'delete duplicates 4 and 5 in Club', 'wipe the Club database',
      'remove this game from my database',
    ],
  },
  {
    need: [['save_active_game']],
    texts: [
      'save this game', 'save', 'save the game to my database', 'store it', 'save my analysis', 'keep this game', 'save changes', 'save game',
      'ctrl s', 'can you save what I did', 'add this game to my collection',
    ],
  },
  {
    need: [['search_games']],
    texts: [
      'find my games against Smith', 'search for games by Carlsen', 'show me games where I lost with black', 'games with the Sicilian',
      'all my draws', 'games in this position', 'find games between Fischer and Spassky', 'my games from last month', 'games from 2024',
      'my wins in under 25 moves', 'who did I beat with the highest rating', 'show my losses', 'find a game with this position', 'Kasparov games',
      'have I played this before?', 'any model games in this line?', 'list the last 10 games', 'games of Tal', 'every game where I played the French',
      'who have I lost to', 'my games with white in 2025', 'short losses', 'Smith vs me', 'draws against higher rated players',
      'long games over 60 moves', 'games by Judit Polgar as black', 'search Candidates 2024', 'where did I play 1.g4', 'look up Morphy',
      'ECO C50 games', 'blitz games from yesterday', 'any games with this pawn structure', 'filter by 1-0',
    ],
  },
  {
    need: [['open_game_from_db']],
    texts: [
      'open game 12', 'open my last game', 'open the third one', 'show me my latest game', 'load a game of Capablanca',
      'open the first game in the list', 'pull up my game against Smith', 'random game from my database', 'show game number 7',
      'take me to my best win', 'open it', 'the next game in the list', 'load my game with Smith', 'put a Morphy game on the board',
    ],
  },
  {
    need: [['get_player_stats']],
    texts: [
      'how am I doing', 'my stats', "what's my win rate with white", 'how do I score with black', 'what openings do I play the most',
      'statistics for Carlsen', 'my best opening', 'my worst opening', 'am I improving?', 'my record against Smith', 'win percentage in the Sicilian',
      'win rate?', 'am I better with white or black', 'how many games did I win', 'my results this year', 'numbers for the Caro in my games',
      'my form lately', 'performance against 1800s', 'which opening should I stop playing',
    ],
  },
  {
    need: [['sync_my_games']],
    texts: [
      'sync my games', 'update my games from lichess', 'import my latest chess.com games', 'refresh my games', 'get my new games',
      'fetch my lichess games', 'my newest games are missing', 'pull in chess.com games', 'sync',
    ],
  },
  {
    need: [['translate_database_comments']],
    texts: [
      'translate the comments of this database to English', 'translate the book into Greek', 'I want the annotations in Spanish',
      'comments to German please', 'I cannot read these Russian notes', 'translate this',
    ],
  },
  {
    need: [['scout_opponent_weaknesses', 'start_opponent_prep']],
    texts: [
      'prepare me for John Smith', 'I play against Ivan Petrov tomorrow', 'scout my opponent', 'what does Testov play', 'weaknesses of Testov',
      'how do I beat Testov', 'what should I play against Testov', 'download games of hikaru from chess.com',
      'analyse my opponent drnykterstein on lichess', 'my next opponent is Testov', 'opponent prep', 'help me beat Testov',
      'round 5 I have black vs Ivanov', "what are my rival's weak spots", 'look up my opponent', 'homework on Testov please',
      'what openings does Testov avoid', 'he plays the Dutch, how do I prepare', 'lichess user penguingm1, how to beat him',
    ],
  },
  {
    need: [['plan_otb_trip', 'search_otb_tournaments']],
    texts: [
      'find me a tournament', 'tournaments in Greece', 'chess tournaments near Thessaloniki in March', 'rapid events next month',
      'cheap opens in Europe', 'is there anything in Sofia this summer', 'events with GM norms', 'plan me a chess trip',
      'two tournaments back to back', 'tournament with entry fee below 50 euros', 'where can I play over the board this weekend', 'any open near me',
      'classical tournaments in Spain in August', 'I want to travel and play chess in Bulgaria', 'chess events in Crete', 'upcoming opens',
      'is there a rapid this Sunday', 'tournaments for under 1800', 'kids tournaments in Athens', 'where can I get an IM norm',
      'strong opens in autumn', 'festival in Dubai', 'I have a free week in July, where should I play', 'tournaments I can reach by train',
      'blitz tournaments in Berlin', 'prize fund over 10000',
    ],
  },
  {
    need: [['start_training_session']],
    texts: [
      'give me puzzles', 'puzzle', "let's do some tactics", 'tactics training', 'start puzzle storm', 'puzzle rush', 'streak', 'daily puzzle',
      'puzzle of the day', 'fork puzzles', 'mate in 2 puzzles', 'harder puzzles', 'easy puzzles please', 'woodpecker', 'blindfold puzzles',
      'train my openings', 'practise my repertoire', 'opening trainer', 'endgame lessons', 'endgame course', 'strategy lessons',
      'coordinates training', 'board vision', 'review my failed puzzles', 'I want to train', 'positional chess lessons', 'train pins',
      'what should I study today', 'something to solve', 'give me 10 forks', 'I am bored, challenge me', 'learn pawn structures', 'exercise',
      'back rank mates', 'skewer practice', '3 minutes of tactics', 'blind tactics', 'where is f6, train me', 'lesson on outposts',
      'quiz my openings', 'how do I get better at chess', 'warm me up before my game', 'mate in one', 'next puzzle', 'a tough one please',
      'drill my repertoire', 'learn the basics of rook endings', 'sacrifices',
    ],
  },
  {
    need: [['build_mistake_puzzle_deck']],
    texts: [
      'make puzzles from my mistakes', 'create a deck from my blunders', 'exercises from my own games', 'turn my errors into puzzles',
      'drill the mistakes I make', 'let me retry my blunders', 'puzzles out of my own games', 'collect my tactical errors',
      'I want to work on my typical mistakes',
    ],
  },
  {
    need: [['start_bot_game']],
    texts: [
      "let's play", 'play a game', 'I want to play against the computer', 'play vs stockfish', 'play a 1500 bot', 'play against Pip',
      'challenge the strongest owl', 'bullet game 1+0 vs bot', 'blitz against a bot', 'play this position against the computer', 'play it out',
      'blindfold game', 'human-like opponent 1600', 'start a game as black', 'new game vs computer 10+5', 'play leela', 'can I play against you?',
      'rematch', 'give me an opponent around 1400', 'I want to beat an owl', 'fancy a game?', 'vs bot', 'quick game', '3+2 against the engine',
      'someone at 1200 level please', 'play from here', 'take over for black', 'game against Ruru', 'I want to play without seeing the pieces',
      'spar with me in the Najdorf', 'fight me', 'the easiest bot', 'one more game', 'can I beat Stockfish at 1800',
      'continue this position with me as white', 'play like a human around 1500',
    ],
  },
  {
    need: [['start_friend_match']],
    texts: [
      'play with a friend', 'invite my friend to a game', 'send a link to play', 'create a game link 5+3', 'challenge my friend',
      'play online with my brother', 'I want to play my friend Nick', '10 minute game with a friend', 'my friend wants to play me',
      '1v1 with a buddy', 'online game with my dad', 'link for a 3+2 match', 'rapid match vs my clubmate',
    ],
  },
  {
    need: [['start_shared_analysis']],
    texts: [
      'share this board', 'analyze together with my friend', 'start a shared analysis', 'live analysis room', 'invite my coach to look at this',
      'create a room', 'share this position with my team', 'show this to a friend live', 'let my trainer see this board',
      'go through this with a friend online', 'send my analysis live', 'screen share the board', 'open a room for the club',
      'collaborate on this position',
    ],
  },
  {
    need: [['start_wise_owl_quiz']],
    texts: [
      'wise owl quiz', 'quiz for my class', 'make a quiz with 10 puzzles', 'quiz with this position for my students', 'multiple choice quiz',
      'start a quiz with my friends', 'kahoot style chess quiz', 'quiz night with friends', '15 questions for my pupils', 'the owl quiz',
      'ask my class about this position',
    ],
  },
  {
    need: [['start_night_flight']],
    texts: [
      'night flight', 'start night flight with 20 puzzles', 'race to the moon', 'puzzle race with friends', 'the owl race', 'the moon game',
      'fly with the owls', 'tactics race', '30 puzzle flight', 'race my friends at puzzles',
    ],
  },
  {
    need: [['create_private_tournament', 'list_private_tournaments', 'open_app_section']],
    texts: [
      'create a tournament', 'make a swiss with 8 players', 'round robin for 4 friends', 'knockout tournament', 'my tournaments',
      'show the standings of my tournament', 'organise a club tournament', 'pairings for the next round', 'tournament with bots',
      'set up a league for the school', 'who is leading our swiss', 'knockout with 16 people', 'blitz tournament for the office',
      'enter results for round 2', 'next round please', 'delete my tournament', 'run a tournament tonight',
    ],
  },
  {
    need: [['list_live_broadcasts', 'open_live_game']],
    texts: [
      'what tournaments are live now', 'watch live games', 'live broadcasts', "show me Carlsen's live game", 'what is being played right now',
      'open the live board of Gukesh', 'follow the world championship', 'is there any chess on right now', 'any live chess', 'top boards right now',
      'I want to see grandmasters playing', 'Tata Steel live', 'put a live game on the board', 'who is winning the Candidates right now',
      'stream of the olympiad', 'follow Firouzja',
    ],
  },
  {
    need: [['list_books', 'open_app_section', 'open_book_study']],
    texts: [
      'my books', 'which books do I have', 'open a book', 'read a book next to the board', 'open my pdf', 'continue reading my book',
      'convert a pdf into a database', 'import a book', 'study with a book', 'open page 30 of my endgame book', 'open an epub', 'where are my pdfs',
      'open chapter 3', 'read with me', 'turn my scanned book into games', 'show my library of books', 'I want to study from a pdf',
      'bring back the book I was reading', 'epub',
    ],
  },
  {
    need: [['change_app_settings']],
    texts: [
      'dark mode', 'switch to light theme', 'christmas theme', 'green board', 'change the pieces', 'merida pieces', 'turn off the sound', 'no sounds',
      'bigger text', 'zoom in', 'zoom to 120%', 'change language to Spanish', 'switch to German', 'hide coordinates', 'show coordinates',
      'turn off legal move dots', 'no animation', 'faster animations', 'let it snow', 'wooden frame', 'use letters instead of figurines',
      'larger notation font', 'everything is too small', 'my eyes hurt, make it darker', 'blue board please', 'I want a different theme',
      'make it dark', 'too bright', 'nicer pieces', 'brown board', 'quiet', 'mute', 'larger letters', 'make everything bigger',
      "français s'il vous plaît", 'english please', 'letters instead of piece icons', 'remove the dots', 'stop animating the pieces', 'velvet theme',
      'show a frame around the board', 'turn on snow', 'make moves with one click', 'reset the theme', 'sound on', 'smaller interface',
    ],
  },
  {
    need: [['open_app_section']],
    texts: [
      'open the library', 'go to databases', 'open the Play tab', 'go to improve', 'take me to the books', 'open watch live', 'show release notes',
      "what's new", 'open a new board', 'new analysis board', 'open the tournaments page', 'open prep', 'open settings', 'where are the minigames',
      'new board', 'databases please', 'home', 'take me to training', 'preferences', 'open release notes', 'blank board', 'second board', 'play page',
      'books tab', 'live tab', 'where do I convert books', 'opponent preparation page',
    ],
  },
  {
    need: [['analyze_last_game_blunder', 'open_game_from_db'], ['board_navigate']],
    texts: [
      'open my last game and go to move 10', 'show me my latest game at move 20',
    ],
  },
  {
    need: [['board_edit_game'], ['start_bot_game']],
    texts: [
      'set up king and pawn against king and let me play it against a 1500',
      'load the fen 8/8/8/4k3/8/8/4P3/4K3 w - - 0 1 and start a game with an owl from there',
    ],
  },
  {
    need: [['search_games'], ['open_game_from_db']],
    texts: [
      'find my games against Smith and open the last one', 'look for a Carlsen win in the Berlin and put it on the board',
    ],
  },
  {
    need: [['change_app_settings'], ['board_controls']],
    texts: [
      'turn on dark mode and flip the board', 'use the green board and hide the engine',
    ],
  },
  {
    need: [['verify_with_stockfish'], ['board_draw_shapes']],
    texts: [
      'show the best move with an arrow', 'draw the threats on the board', 'show me the plan with arrows',
    ],
  },
  {
    need: [['verify_with_stockfish'], ['board_play_moves']],
    texts: [
      'add the engine line as a variation', 'play the best move for me', 'show me how to win this move by move',
    ],
  },
  {
    need: [['analyze_last_game_blunder', 'open_game_from_db'], ['save_active_game']],
    texts: [
      'analyze my last game and save it with a comment',
    ],
  },
  {
    need: [['build_repertoire_preview'], ['save_repertoire_to_db']],
    texts: [
      'build a Caro-Kann repertoire as black for 1600 and save it',
    ],
  },
  {
    need: [['open_book_study'], ['board_controls']],
    texts: [
      'open my endgame book at page 12 and put the moves below the board',
    ],
  },
  {
    need: [['scout_opponent_weaknesses', 'start_opponent_prep'], ['build_repertoire_preview']],
    texts: [
      'scout Testov and build me a repertoire against what he plays, I am 1800',
    ],
  },
  {
    need: [['build_repertoire_preview']],
    before: ['I want a Sicilian repertoire, I am 1800', 'Do you want it for White or Black?'],
    texts: ['black'],
  },
  {
    need: [['build_repertoire_preview']],
    before: ['Build me a repertoire against the London', 'What is your Elo and what style do you like?'],
    texts: ['1700, aggressive'],
  },
  {
    need: [['save_repertoire_to_db']],
    before: ['Build me a Caro-Kann repertoire for black, 1700', 'I built 6 chapters. Shall I save it?'],
    texts: ['yes, save it'],
  },
  {
    need: [['open_game_from_db']],
    before: ['find my games against Smith', 'I found 3 games: 1. Smith - You 2. You - Smith 3. Smith - You'],
    texts: ['the second one'],
  },
  {
    need: [['open_game_from_db']],
    before: ['show my losses with black', 'You have 12 losses.'],
    texts: ['open the last one'],
  },
  {
    need: [['search_games']],
    before: ['show my losses with black', 'You have 12 losses.'],
    texts: ['and with white?'],
  },
  {
    need: [['search_games']],
    before: ['find my wins', 'You have 40 wins.'],
    texts: ['only from 2025'],
  },
  {
    need: [['start_bot_game']],
    before: ['I want to play an owl', 'Which time control do you want?'],
    texts: ['make it 10 minutes'],
  },
  {
    need: [['start_bot_game']],
    before: ['play a game against a 1500', 'Which colour do you want?'],
    texts: ['as black'],
  },
  {
    need: [['start_bot_game']],
    before: ['this endgame is hard', 'Do you want to play it out against the computer?'],
    texts: ['yes'],
  },
  {
    need: [['board_play_moves']],
    before: ['what should I play?', 'Nxd4 is best. Shall I play it on the board?'],
    texts: ['yes please'],
  },
  {
    need: [['verify_with_stockfish']],
    before: ['what should I play?', 'Nf3 is best.'],
    texts: ['and after Bg5?', 'why?', 'why not Bxf7?'],
  },
  {
    need: [['board_draw_shapes']],
    before: ['what is the plan here?', 'White attacks on the kingside.'],
    texts: ['show me with arrows'],
  },
  {
    need: [['search_otb_tournaments']],
    before: ['tournaments in Greece in March', 'I found 5 tournaments.'],
    texts: ['only rapid', 'what about Bulgaria?'],
  },
  {
    need: [['create_private_tournament']],
    before: ['create a swiss tournament for 8 players', 'How many rounds?'],
    texts: ['6 rounds'],
  },
  {
    need: [['board_controls']],
    before: ['make the board bigger', 'Done.'],
    texts: ['a bit bigger'],
  },
  {
    need: [['change_app_settings']],
    before: ['change the theme', 'Which theme do you want?'],
    texts: ['darker'],
  },
  {
    need: [['board_controls']],
    before: ['flip the board', 'Done.'],
    texts: ['flip it back'],
  },
  {
    need: [['board_edit_game']],
    before: ['delete this variation', 'Done.'],
    texts: ['undo that'],
  },
  {
    need: [['start_training_session']],
    before: ['give me fork puzzles', 'Here you go.'],
    texts: ['harder'],
  },
  {
    need: [['board_navigate']],
    before: ['go to move 10', 'Done.'],
    texts: ['next'],
  },
  {
    need: [['scout_opponent_weaknesses']],
    before: ['help me prepare for tomorrow', 'Who is your opponent?'],
    texts: ['Ivan Testov'],
  },
  {
    need: [['create_database']],
    before: ['make a new database', 'What name do you want?'],
    texts: ['Club games'],
  },
  {
    need: [['start_friend_match']],
    before: ['I want to play my friend', 'Which time control and colour?'],
    texts: ['5+3 and I take white'],
  },
  {
    need: [['open_live_game']],
    before: ['what tournaments are live now', 'There are 3 live tournaments.'],
    texts: ['the first one'],
  },
  {
    need: [['open_book_study']],
    before: ['which books do I have', 'You have one book about endgames.'],
    texts: ['open it'],
  },
];
