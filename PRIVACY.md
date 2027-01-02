# Privacy policy of Ruru Chess

Version 5.0.0 · 31 December 2026

## Who is responsible

Evangelos Polymeras, Greece. Contact and reports: ruruchessofficial@gmail.com

## In short

- An account only if you want Friends (a nickname, no email or password). No adverts, no usage statistics, no cookies on our pages. The page of a link keeps your name, language, room key and display choices in that browser.
- Your databases, books, private tournaments and classes, settings and training progress stay on your computer.
- The AI Assistant and the connection for other AI programs are off until you turn them on. Then parts of your games and books may go to the AI service you chose.
- The internet is used only by the online functions listed below. Some are on by default and can be turned off in Settings.

## A game, shared analysis or tactics race by link

If you create or open such a link, our server (Cloudflare Workers) receives:

- the name you type (it can be a nickname),
- the moves and clock of the game, the shared game with its variations, comments, arrows, engine lines and quiz questions/answers (with the moves you had on your board when you answered, and what you wrote about the question), or the puzzles, answers, moves and times of a tactics race,
- the chat messages of a game or a shared analysis, with the name and time of each,
- your IP address and browser details, which Cloudflare processes to deliver and protect the connection.

In a quiz or a tactics race, the host sees what each player answered and, in a quiz, what the player wrote about it. The host’s app keeps the names, the answers and these notes on the host’s computer until the host deletes them there. For pupils, a first name or a nickname is enough.

Anyone who has the link can open it, so share it only with the people you mean to. A room is deleted about one day after its last activity, once nobody is connected. Copies may remain in Cloudflare’s automatic recovery backups for up to 30 days. We do not sell this data or use it for anything else, and we look at content only for a report, a legal obligation or a security problem.

Legal basis: providing the function you asked for (GDPR article 6(1)(b)) and keeping the service secure (article 6(1)(f)). Cloudflare acts as our processor and may process data outside the EU, under the safeguards of its data processing agreement.

## Chat in a game

Only the two players can read the chat of a game. Spectators who open the link do not receive it. It is not end-to-end encrypted. The room keeps the latest 80 messages and deletes them with the room, about 24 hours after the last move or message once nobody is connected. To report a message, write to the address above with the link, the text and the time, before the room is deleted.

## Chat in a shared analysis

Everyone with the link can read the chat, including people who join later. It is not end-to-end encrypted. It is deleted with the room. The host can remove a participant, which also locks the room to new guests. If the host unlocks it, anyone with the link can enter again. To report a message, write to the address above with the link, the text and the time, before the room is deleted.

## Voice and camera

Nothing connects until you press “Join voice”. Microphone and camera stay off until you switch them on.

- Sound and video travel end-to-end encrypted (DTLS-SRTP) between the participants. We do not receive, record or store them.
- The other participants in voice can see your IP address, which shows your rough area and internet provider.
- To set up the connection, your browser contacts Cloudflare’s STUN/TURN servers (when a direct connection is blocked by your network, encrypted audio/video is relayed through Cloudflare TURN), and our server forwards the connection details without storing them.

## Friends, teams, messages and files

Only if you create an account. You must be at least 16 and accept the terms of use. Our server stores:

- your name with its number, a random user ID, a hash of your secret key, when the account was created, and which terms you accepted and when, with your confirmation of age,
- your friends, requests, blocked users, teams, roles and invitations,
- your Lichess and Chess.com usernames if you add them. Your friends see them, and their apps may look up your public games there,
- whether you are online, away, in a game or in a shared analysis. Your friends and team members see it, except people you have blocked, and friends can join or watch that room,
- messages and invitations. They are not end-to-end encrypted, so we are technically able to access them. We do not monitor them and look only for a report, a legal obligation or a security problem. An open game invitation sent to a team reaches every member. The first member to accept plays, and other members who open it watch the moves but not the chat,
- the files you send (games only, as plain-text PGN up to 1 MB; our server checks their format automatically before storing them), readable by the people in that conversation,
- your reports: reason, your text, and a copy of the reported message.

How long it is kept:

- account, friends and teams: until you delete them,
- messages: until they or their conversation are deleted. Only about the latest 5000 of each conversation are kept,
- files: deleted automatically after 7 days, or earlier if you delete the message (the message with the file’s name follows the rule for messages),
- reports: until handled and at most 180 days,
- the IP address of a new registration, used against mass sign-ups: one hour,
- request counts per IP address, used against abuse of rooms and Friends: about one minute,
- emails you send us: as long as needed to handle them and at most 12 months, unless the law requires longer.

Legal basis: providing the account and the functions you asked for (article 6(1)(b)), preventing abuse and confirming age (article 6(1)(f)), and handling notices of illegal content (article 6(1)(c)). A name is required for an account. Everything else is optional. There are no automated decisions about you.

Recipients: the people you communicate with, Cloudflare as hosting provider, Google for email sent to our Gmail address under its own terms, and authorities when the law requires it. Cloudflare and Google may process data outside the EU.

## Deleting your account

Friends → ⋮ → Delete account. The account closes at once and within minutes the server deletes your name and key, friendships and blocks on both sides, all your private conversations (for both people), your messages and memberships in teams, your files and the reports by or about you. If you own a team, another member becomes owner. If you are its last member, it is deleted.

What we cannot recall: copies that others already downloaded or saved. Cloudflare’s automatic recovery backups expire within 30 days and are not used to restore deleted accounts. Rooms by link are separate from the account and expire by themselves.

If you have no access to the app, write to the address above with your Name#TAG. We may ask for something that shows the account is yours. Never send us your recovery code.

## Private tournaments and classes

Tournaments and classes (lists of player names) are stored only on your computer and are not sent anywhere. Only the AI Assistant, if you turn it on, can see their names and sizes, and the games in your databases. For pupils, write a first name or a nickname. You can delete them from the app whenever you want. “From a team” copies into the tournament only the nicknames of the members of a Friends team. The games you enter go into a Library database on your computer. The database stays when you delete the tournament, and you delete it separately.

## Feedback

The Feedback button (top right) sends your message to our server only when you press Send: the type (problem, idea, other), your text, the app version and language, and your email only if you write it so we can reply. We keep it until we have read and handled it and at most 12 months. Your IP address is kept for one hour, only to stop abuse (at most 5 messages per hour). Legal basis: handling the message you chose to send (article 6(1)(f)) and, if you gave an email, your consent to a reply (article 6(1)(a)). To have a message deleted earlier, write to the address above.

## AI Assistant

Off until you turn it on in Settings, with your own key for an AI service or with an AI program on your own computer (Ollama, LM Studio). Nothing of it passes through our server. The key is kept in a file on your computer and goes only to the service you chose.

With a service on the internet (Google Gemini, OpenAI, Anthropic, OpenRouter or an address you type), your computer sends it:

- what you write or say to the assistant, with the latest 10 messages of the chat,
- the position or game on the board, with its players, result and comments,
- what the assistant looks up to answer you: for example games, names of players and statistics from your databases, or the names and sizes of your tournaments and classes,
- when it looks for a book: the names of your books, and of up to 25 PDF or EPUB files on your computer (from the Desktop, Downloads, Documents and the folders you opened databases from) whose name or folder shows that they are about chess. The names of your other files are not sent, and neither are the files themselves,
- if you choose the AI option for a book or a repertoire: its text, moves and comments, and pictures of its diagrams,
- if you ask it to read a scoresheet: the photo of the scoresheet, with the names on it.

The service applies its own privacy policy and the terms of your account there, and may process the data outside the EU. With an AI program on your own computer, nothing leaves it. The chat is not saved and is gone when you close the window.

## Moves by voice and speaking to the assistant

The microphone opens when you press its button. It opens together with the board only if you turn on “Hands-free” in Settings.

- The moves you say on the board (including in Blindfold Chess) are understood on your computer, with a model that is downloaded once (1-click from the board microphone). The sound is not saved and not sent anywhere, and the voice that says the moves is part of the app. Ruru keeps only eight numbers on your computer, one for each letter of the board, to understand your voice better. “Forget my voice” in Settings deletes them.
- When you speak to the assistant, your words become text on your computer if you have installed Whisper from Settings (Whisper in Settings is only for AI Assistant chat). Otherwise, and at the “0.2s” speed for instant moves, the sound goes to the speech service of the browser the app runs in (for example of Google or Microsoft), or to Gemini or OpenAI with your key.

## Other AI programs

Off until you turn it on in Settings. Then AI programs on this computer that have the key of Ruru can read your databases, the position on the board, the answers of your engines, and the names of your books and of chess PDF or EPUB files, as described under “AI Assistant”. Such a program usually sends what it reads to its own AI service, under that service’s privacy policy. A change or app action (a new or renamed database, a saved repertoire, opening a book or starting a game/room) is made only after you press “Allow” in Ruru. Ruru accepts these connections only from this computer and sends us nothing about them.

## Other services the app contacts

These requests go directly from your computer. Each service sees your IP address and applies its own privacy policy.

- Lichess, on by default: big tournaments in progress are checked while the main window is open (Settings → Watch Live), and positions with up to 7 pieces are looked up in endgame tablebases (Settings → Online tablebases).
- Lichess, when you use it: live games, the sign-in you start yourself (its token is stored only on your computer), games of the usernames you type, opening statistics for the positions of a repertoire you build.
- Chess.com, when you use it: public games of the usernames you type.
- Lichess (FIDE player lookups), when you use it: the FIDE ID you search for when preparing for an opponent.
- GitHub & GitHub Pages (ruruchess.github.io): the check for a new version, on by default (Settings), the download of a new version, which starts by itself unless you turn it off in Settings (installing it always waits for your click), the tournament catalog when you open the OTB Tournaments tab or an AI looks for tournaments for you (refreshed at most every 6 hours), and the downloads you ask for (Stockfish, Lc0, Maia, puzzle collections, the optional scanned-book reader pack, the model for moves by voice and the Whisper program). Stockfish downloads on first start if you leave it selected in the installer. Maia-2, with which the bots play like people, is already inside the program; only a copy you start from the source code downloads it, the first time you open the bots, unless you have turned off automatic downloads.
- database.lichess.org, storage.lczero.org and huggingface.co (the Whisper model): downloads you ask for.
- The AI service you connect yourself: see “AI Assistant”.
- lumbrasgigabase.com, chess-results.com, calendar.fide.com and translate.google.com: open in your browser only when you click their links (reference database page or OTB tournament links).
- YouTube (Google), Twitch (Amazon) and Kick, only when you use the Video panel: nothing connects until you paste a video link yourself, ask the AI Assistant for a video or, in a shared analysis, press “Watch” on a video shared by the host or by a participant allowed to edit (again for each new video). Videos load directly from youtube-nocookie.com, player.twitch.tv or player.kick.com under each service’s privacy policy (for YouTube: Google Privacy Policy at https://policies.google.com/privacy and YouTube Terms of Service at https://www.youtube.com/t/terms).

## Accounts from test versions

An account from the Friends test before 3.0.0 asks you to accept the terms and confirm your age before it connects. You can download or delete it instead, without accepting.

## Your rights

You can ask for access, correction, deletion, restriction or portability of your data, and you can object to its processing. Friends → ⋮ → Download my data gives you your account data and the messages you wrote. For anything else write to the address above. We answer within one month. You can also complain to the Hellenic Data Protection Authority (www.dpa.gr) or to the authority of your country.

<!-- el -->

# Πολιτική απορρήτου του Ruru Chess

Έκδοση 5.0.0 · 31 Δεκεμβρίου 2026

## Ποιος είναι υπεύθυνος

Evangelos Polymeras, Ελλάδα. Επικοινωνία και αναφορές: ruruchessofficial@gmail.com

## Με λίγα λόγια

- Λογαριασμός μόνο αν θέλεις τους Φίλους (ψευδώνυμο, χωρίς email και κωδικό). Χωρίς διαφημίσεις, στατιστικά χρήσης και cookies στις σελίδες μας. Η σελίδα ενός link κρατά στον browser το όνομά σου, τη γλώσσα, το κλειδί του δωματίου και τις επιλογές εμφάνισης.
- Οι βάσεις, τα βιβλία, τα ιδιωτικά τουρνουά και οι τάξεις, οι ρυθμίσεις και η πρόοδός σου μένουν στον υπολογιστή σου.
- Ο Βοηθός AI και η σύνδεση για άλλα προγράμματα AI είναι κλειστά ώσπου να τα ανοίξεις. Τότε μέρη από τις παρτίδες και τα βιβλία σου μπορεί να πάνε στην υπηρεσία AI που διάλεξες.
- Το διαδίκτυο το χρησιμοποιούν μόνο οι online λειτουργίες παρακάτω. Μερικές είναι ανοιχτές από την αρχή και κλείνουν από τις Ρυθμίσεις.

## Παρτίδα, κοινή ανάλυση ή αγώνας τακτικών με link

Αν φτιάξεις ή ανοίξεις τέτοιο link, ο server μας (Cloudflare Workers) λαμβάνει:

- το όνομα που γράφεις (μπορεί να είναι ψευδώνυμο),
- τις κινήσεις και το ρολόι της παρτίδας, την παρτίδα της κοινής ανάλυσης με βαριάντες, σχόλια, βέλη, γραμμές μηχανής και ερωτήσεις/απαντήσεις quiz (με τις κινήσεις που είχες στη σκακιέρα σου όταν απάντησες, και ό,τι έγραψες για την ερώτηση), ή τα puzzles, τις απαντήσεις, τις κινήσεις και τους χρόνους ενός αγώνα τακτικών,
- τα μηνύματα του chat της παρτίδας ή της κοινής ανάλυσης, με το όνομα και την ώρα του καθενός,
- τη διεύθυνση IP και στοιχεία του browser σου, που επεξεργάζεται η Cloudflare για να λειτουργεί και να προστατεύεται η σύνδεση.

Σε quiz ή αγώνα τακτικών, ο οικοδεσπότης βλέπει τι απάντησε κάθε παίκτης και, στο quiz, τι έγραψε για την ερώτηση. Η εφαρμογή του κρατά τα ονόματα, τις απαντήσεις και αυτά τα κείμενα στον δικό του υπολογιστή, ώσπου να τα διαγράψει από εκεί. Για μαθητές αρκεί το μικρό όνομα ή ένα ψευδώνυμο.

Όποιος έχει το link μπορεί να το ανοίξει, γι’ αυτό δώσ’ το μόνο σε όσους θέλεις. Το δωμάτιο σβήνει περίπου μία μέρα μετά την τελευταία δραστηριότητα, όταν δεν είναι κανείς συνδεδεμένος. Αντίγραφα μπορεί να μείνουν στα αυτόματα αντίγραφα ασφαλείας της Cloudflare έως 30 μέρες. Δεν πουλάμε και δεν χρησιμοποιούμε αυτά τα δεδομένα για τίποτε άλλο, και βλέπουμε περιεχόμενο μόνο για αναφορά, νομική υποχρέωση ή πρόβλημα ασφάλειας.

Νομική βάση: η παροχή της λειτουργίας που ζήτησες (ΓΚΠΔ άρθρο 6 παρ. 1 β) και η ασφάλεια της υπηρεσίας (άρθρο 6 παρ. 1 στ). Η Cloudflare είναι εκτελούσα την επεξεργασία και μπορεί να επεξεργάζεται δεδομένα εκτός ΕΕ, με τις εγγυήσεις της σύμβασης επεξεργασίας της.

## Chat στην παρτίδα

Το chat μιας παρτίδας το διαβάζουν μόνο οι δύο παίκτες. Οι θεατές που ανοίγουν το link δεν το λαμβάνουν. Δεν είναι κρυπτογραφημένο end-to-end. Το δωμάτιο κρατά τα τελευταία 80 μηνύματα και τα σβήνει μαζί του, περίπου 24 ώρες μετά την τελευταία κίνηση ή το τελευταίο μήνυμα, όταν δεν είναι κανείς συνδεδεμένος. Για αναφορά μηνύματος γράψε στη διεύθυνση πιο πάνω με το link, το κείμενο και την ώρα, πριν σβήσει το δωμάτιο.

## Chat στην κοινή ανάλυση

Το διαβάζει όποιος έχει το link, και όσοι μπουν αργότερα. Δεν είναι κρυπτογραφημένο end-to-end. Σβήνει μαζί με το δωμάτιο. Ο οικοδεσπότης μπορεί να βγάλει έναν συμμετέχοντα, και τότε το δωμάτιο κλειδώνει για νέους καλεσμένους. Αν το ξεκλειδώσει, μπαίνει πάλι όποιος έχει το link. Για αναφορά μηνύματος γράψε στη διεύθυνση πιο πάνω με το link, το κείμενο και την ώρα, πριν σβήσει το δωμάτιο.

## Φωνή και κάμερα

Τίποτα δεν συνδέεται πριν πατήσεις «Μπες στη φωνή». Μικρόφωνο και κάμερα μένουν κλειστά ώσπου να τα ανοίξεις εσύ.

- Ήχος και εικόνα πηγαίνουν κρυπτογραφημένα end-to-end (DTLS-SRTP) ανάμεσα στους συμμετέχοντες. Δεν τα λαμβάνουμε, δεν τα καταγράφουμε και δεν τα αποθηκεύουμε.
- Όσοι είναι στη φωνή μπορούν να δουν τη διεύθυνση IP σου, που δείχνει περίπου την περιοχή και τον πάροχό σου.
- Για να στηθεί η σύνδεση, ο browser σου μιλά με τους STUN/TURN servers της Cloudflare (όταν το δίκτυο δεν επιτρέπει απευθείας σύνδεση, ο ήχος/εικόνα περνούν κρυπτογραφημένα μέσω Cloudflare TURN) και ο server μας προωθεί τα στοιχεία σύνδεσης χωρίς να τα αποθηκεύει.

## Φίλοι, ομάδες, μηνύματα και αρχεία

Μόνο αν φτιάξεις λογαριασμό. Πρέπει να είσαι τουλάχιστον 16 ετών και να δεχτείς τους όρους χρήσης. Ο server μας αποθηκεύει:

- το όνομά σου με τον αριθμό του, ένα τυχαίο αναγνωριστικό, hash του μυστικού κλειδιού, πότε φτιάχτηκε ο λογαριασμός, ποιους όρους δέχτηκες και πότε, με την επιβεβαίωση της ηλικίας,
- φίλους, αιτήματα, μπλοκαρισμένους, ομάδες, ρόλους και προσκλήσεις,
- τα usernames σου σε Lichess και Chess.com, αν τα δηλώσεις. Τα βλέπουν οι φίλοι σου και η εφαρμογή τους μπορεί να ψάξει εκεί τις δημόσιες παρτίδες σου,
- αν είσαι online, λείπεις, είσαι σε παρτίδα ή σε κοινή ανάλυση. Το βλέπουν φίλοι και μέλη των ομάδων σου, εκτός από όσους έχεις μπλοκάρει, και οι φίλοι μπορούν να μπουν ή να δουν το δωμάτιο,
- μηνύματα και προσκλήσεις. Δεν είναι κρυπτογραφημένα end-to-end, άρα τεχνικά έχουμε δυνατότητα πρόσβασης. Δεν τα παρακολουθούμε και τα βλέπουμε μόνο για αναφορά, νομική υποχρέωση ή πρόβλημα ασφάλειας. Μια ανοιχτή πρόσκληση σε παρτίδα που στέλνεται σε ομάδα φτάνει σε όλα τα μέλη. Παίζει το πρώτο μέλος που τη δέχεται, και όσα μέλη την ανοίξουν μετά βλέπουν τις κινήσεις αλλά όχι το chat,
- τα αρχεία που στέλνεις (μόνο παρτίδες, σε PGN απλού κειμένου έως 1 MB· ο server μας ελέγχει αυτόματα τη μορφή τους πριν τα αποθηκεύσει), που τα διαβάζουν όσοι είναι στη συνομιλία,
- τις αναφορές σου: λόγο, κείμενο και αντίγραφο του μηνύματος που ανέφερες.

Πόσο κρατιούνται:

- λογαριασμός, φίλοι και ομάδες: ώσπου να τα διαγράψεις,
- μηνύματα: ώσπου να σβηστούν αυτά ή η συνομιλία τους. Κρατιούνται μόνο περίπου τα τελευταία 5000 κάθε συνομιλίας,
- αρχεία: σβήνονται αυτόματα σε 7 μέρες, ή νωρίτερα αν σβήσεις το μήνυμα (το μήνυμα με το όνομα του αρχείου ακολουθεί τον κανόνα των μηνυμάτων),
- αναφορές: ώσπου να εξεταστούν και το πολύ 180 μέρες,
- η διεύθυνση IP μιας νέας εγγραφής, κατά των μαζικών εγγραφών: μία ώρα,
- πλήθος αιτημάτων ανά διεύθυνση IP, κατά της κατάχρησης δωματίων και Φίλων: περίπου ένα λεπτό,
- τα email που μας στέλνεις: όσο χρειάζεται για να απαντηθούν και το πολύ 12 μήνες, εκτός αν ο νόμος απαιτεί περισσότερο.

Νομική βάση: παροχή του λογαριασμού και των λειτουργιών που ζήτησες (άρθρο 6 παρ. 1 β), πρόληψη κατάχρησης και επιβεβαίωση ηλικίας (άρθρο 6 παρ. 1 στ), χειρισμός ειδοποιήσεων για παράνομο περιεχόμενο (άρθρο 6 παρ. 1 γ). Για λογαριασμό απαιτείται ένα όνομα. Τα υπόλοιπα είναι προαιρετικά. Δεν λαμβάνονται αυτοματοποιημένες αποφάσεις για σένα.

Αποδέκτες: όσοι επικοινωνούν μαζί σου, η Cloudflare ως πάροχος φιλοξενίας, η Google για τα email προς τη διεύθυνση Gmail μας με τους δικούς της όρους, και οι αρχές όταν το απαιτεί ο νόμος. Cloudflare και Google μπορεί να επεξεργάζονται δεδομένα εκτός ΕΕ.

## Διαγραφή λογαριασμού

Φίλοι → ⋮ → Διαγραφή λογαριασμού. Ο λογαριασμός κλείνει αμέσως και μέσα σε λίγα λεπτά ο server σβήνει όνομα και κλειδί, φιλίες και μπλοκ και από τις δύο πλευρές, όλες τις προσωπικές συνομιλίες σου (και για τους δύο), τα μηνύματα και τη συμμετοχή σου στις ομάδες, τα αρχεία σου και τις αναφορές από σένα ή για σένα. Αν έχεις ομάδα, ιδιοκτήτης γίνεται άλλο μέλος. Αν είσαι το τελευταίο, η ομάδα σβήνεται.

Τι δεν μπορούμε να πάρουμε πίσω: αντίγραφα που κατέβασαν ή αποθήκευσαν ήδη άλλοι. Τα αυτόματα αντίγραφα ασφαλείας της Cloudflare λήγουν μέσα σε 30 μέρες και δεν χρησιμοποιούνται για επαναφορά διαγραμμένων λογαριασμών. Τα δωμάτια με link είναι άσχετα με τον λογαριασμό και λήγουν μόνα τους.

Αν δεν έχεις πρόσβαση στην εφαρμογή, γράψε στη διεύθυνση πιο πάνω με το Όνομα#TAG σου. Μπορεί να σου ζητήσουμε κάτι που δείχνει ότι ο λογαριασμός είναι δικός σου. Μη μας στείλεις ποτέ τον κωδικό ανάκτησης.

## Ιδιωτικά τουρνουά και τάξεις

Τα τουρνουά και οι τάξεις (λίστες με ονόματα παικτών) αποθηκεύονται μόνο στον υπολογιστή σου και δεν στέλνονται πουθενά. Μόνο ο Βοηθός AI, αν τον ανοίξεις, μπορεί να δει τα ονόματα και το μέγεθός τους, και τις παρτίδες στις βάσεις σου. Για μαθητές γράψε μικρό όνομα ή ψευδώνυμο. Τα σβήνεις όποτε θέλεις από την εφαρμογή. Το «Από ομάδα» αντιγράφει στο τουρνουά μόνο τα ψευδώνυμα των μελών μιας ομάδας των Φίλων. Οι παρτίδες που περνάς μπαίνουν σε βάση της Βιβλιοθήκης στον υπολογιστή σου. Η βάση μένει και όταν σβήσεις το τουρνουά, και τη σβήνεις χωριστά.

## Feedback

Το κουμπί Feedback (πάνω δεξιά) στέλνει το μήνυμά σου στον server μας μόνο όταν πατήσεις Αποστολή: το είδος (πρόβλημα, ιδέα, άλλο), το κείμενό σου, την έκδοση και τη γλώσσα της εφαρμογής, και το email σου μόνο αν το γράψεις για να σου απαντήσουμε. Το κρατάμε ώσπου να το διαβάσουμε και να το χειριστούμε και το πολύ 12 μήνες. Η διεύθυνση IP σου κρατιέται μία ώρα, μόνο κατά της κατάχρησης (ως 5 μηνύματα την ώρα). Νομική βάση: ο χειρισμός του μηνύματος που διάλεξες να στείλεις (άρθρο 6 παρ. 1 στ) και, αν έδωσες email, η συγκατάθεσή σου για απάντηση (άρθρο 6 παρ. 1 α). Για να σβηστεί νωρίτερα ένα μήνυμα, γράψε στη διεύθυνση πιο πάνω.

## Βοηθός AI

Κλειστός ώσπου να τον ανοίξεις στις Ρυθμίσεις, με δικό σου κλειδί για μια υπηρεσία AI ή με ένα πρόγραμμα AI στον υπολογιστή σου (Ollama, LM Studio). Τίποτα από αυτά δεν περνά από τον server μας. Το κλειδί μένει σε αρχείο στον υπολογιστή σου και πηγαίνει μόνο στην υπηρεσία που διάλεξες.

Σε υπηρεσία στο διαδίκτυο (Google Gemini, OpenAI, Anthropic, OpenRouter ή διεύθυνση που γράφεις εσύ) ο υπολογιστής σου στέλνει:

- όσα γράφεις ή λες στον βοηθό, με τα τελευταία 10 μηνύματα της συζήτησης,
- τη θέση ή την παρτίδα στη σκακιέρα, με τους παίκτες, το αποτέλεσμα και τα σχόλιά της,
- όσα ψάχνει ο βοηθός για να σου απαντήσει: για παράδειγμα παρτίδες, ονόματα παικτών και στατιστικά από τις βάσεις σου, ή τα ονόματα και το μέγεθος των τουρνουά και των τάξεών σου,
- όταν ψάχνει βιβλίο: τα ονόματα των βιβλίων σου και έως 25 αρχείων PDF ή EPUB του υπολογιστή σου (από την Επιφάνεια εργασίας, τις Λήψεις, τα Έγγραφα και τους φακέλους απ’ όπου άνοιξες βάσεις) που το όνομα ή ο φάκελός τους δείχνει ότι είναι για σκάκι. Τα ονόματα των άλλων αρχείων σου δεν στέλνονται, ούτε τα ίδια τα αρχεία,
- αν διαλέξεις την επιλογή AI σε βιβλίο ή ρεπερτόριο: το κείμενο, τις κινήσεις και τα σχόλιά του, και εικόνες από τα διαγράμματά του,
- αν του ζητήσεις να διαβάσει ένα παρτιδόφυλλο: τη φωτογραφία του, με τα ονόματα που γράφει.

Η υπηρεσία εφαρμόζει τη δική της πολιτική απορρήτου και τους όρους του λογαριασμού σου εκεί, και μπορεί να επεξεργάζεται τα δεδομένα εκτός ΕΕ. Με πρόγραμμα AI στον υπολογιστή σου δεν φεύγει τίποτα. Η συζήτηση δεν αποθηκεύεται και χάνεται όταν κλείσεις το παράθυρο.

## Κινήσεις με τη φωνή και ομιλία στον βοηθό

Το μικρόφωνο ανοίγει όταν πατάς το κουμπί του. Μαζί με τη σκακιέρα ανοίγει μόνο αν βάλεις το «Χωρίς χέρια» στις Ρυθμίσεις.

- Τις κινήσεις που λες στη σκακιέρα (και στο Τυφλό Σκάκι) τις καταλαβαίνει ο υπολογιστής σου, με ένα μοντέλο που κατεβαίνει μία φορά (με 1 κλικ από το μικρόφωνο της σκακιέρας). Ο ήχος δεν αποθηκεύεται και δεν στέλνεται πουθενά, και η φωνή που λέει τις κινήσεις είναι μέσα στην εφαρμογή. Το Ruru κρατά στον υπολογιστή σου μόνο οκτώ αριθμούς, έναν για κάθε γράμμα της σκακιέρας, για να καταλαβαίνει καλύτερα τη φωνή σου. Το «Ξέχνα τη φωνή μου» στις Ρυθμίσεις τους σβήνει.
- Όταν μιλάς στον βοηθό, τα λόγια σου γίνονται κείμενο στον υπολογιστή σου, αν έχεις εγκαταστήσει το Whisper από τις Ρυθμίσεις (το Whisper στις Ρυθμίσεις είναι μόνο για τη συνομιλία με τον Βοηθό AI). Αλλιώς, και στην ταχύτητα «0.2s» για άμεσες κινήσεις, ο ήχος πηγαίνει στην υπηρεσία ομιλίας του browser όπου τρέχει η εφαρμογή (για παράδειγμα της Google ή της Microsoft), ή στο Gemini ή στην OpenAI με το κλειδί σου.

## Άλλα προγράμματα AI

Κλειστό ώσπου να το ανοίξεις στις Ρυθμίσεις. Τότε, προγράμματα AI σε αυτόν τον υπολογιστή που έχουν το κλειδί του Ruru μπορούν να διαβάζουν τις βάσεις σου, τη θέση στη σκακιέρα, τις απαντήσεις των μηχανών σου, και τα ονόματα των βιβλίων σου και σκακιστικών αρχείων PDF ή EPUB, όπως γράφει στο «Βοηθός AI». Ένα τέτοιο πρόγραμμα συνήθως στέλνει όσα διαβάζει στη δική του υπηρεσία AI, με τη δική της πολιτική απορρήτου. Κάθε αλλαγή ή δράση στην εφαρμογή (νέα βάση, μετονομασία βάσης, αποθήκευση ρεπερτορίου, άνοιγμα βιβλίου ή εκκίνηση δωματίου/παρτίδας) γίνεται μόνο αφού πατήσεις «Επιτρέπω» στο Ruru. Το Ruru δέχεται αυτές τις συνδέσεις μόνο από αυτόν τον υπολογιστή και δεν μας στέλνει τίποτα γι’ αυτές.

## Άλλες υπηρεσίες με τις οποίες συνδέεται η εφαρμογή

Τα αιτήματα φεύγουν κατευθείαν από τον υπολογιστή σου. Κάθε υπηρεσία βλέπει την IP σου και εφαρμόζει τη δική της πολιτική απορρήτου.

- Lichess, ανοιχτό από την αρχή: έλεγχος για μεγάλα τουρνουά σε εξέλιξη όσο είναι ανοιχτό το κύριο παράθυρο (Ρυθμίσεις → Ζωντανά) και αναζήτηση θέσεων έως 7 κομματιών σε πίνακες φινάλε (Ρυθμίσεις → Online tablebases).
- Lichess, όταν το χρησιμοποιείς: ζωντανές παρτίδες, η σύνδεση που ξεκινάς εσύ (το token μένει μόνο στον υπολογιστή σου), παρτίδες των ονομάτων χρήστη που γράφεις, στατιστικά ανοιγμάτων για τις θέσεις ενός ρεπερτορίου που χτίζεις.
- Chess.com, όταν το χρησιμοποιείς: δημόσιες παρτίδες των ονομάτων χρήστη που γράφεις.
- Lichess (στοιχεία παικτών FIDE), όταν το χρησιμοποιείς: το FIDE ID που ψάχνεις στην προετοιμασία για αντίπαλο.
- GitHub & GitHub Pages (ruruchess.github.io): ο έλεγχος νέας έκδοσης, ανοιχτός από την αρχή (Ρυθμίσεις), η λήψη της νέας έκδοσης, που ξεκινά μόνη της αν δεν την κλείσεις στις Ρυθμίσεις (η εγκατάσταση περιμένει πάντα το κλικ σου), ο κατάλογος τουρνουά όταν ανοίγεις την καρτέλα «OTB Τουρνουά» ή όταν ένα AI ψάχνει τουρνουά για σένα (ανανεώνεται το πολύ κάθε 6 ώρες), και οι λήψεις που ζητάς (Stockfish, Lc0, Maia, συλλογές γρίφων, το προαιρετικό πακέτο σκαναρισμένων βιβλίων, το μοντέλο για τις κινήσεις με τη φωνή και το πρόγραμμα Whisper). Το Stockfish κατεβαίνει στην πρώτη εκκίνηση, αν το αφήσεις επιλεγμένο στον εγκαταστάτη. Το Maia-2, με το οποίο τα bots παίζουν σαν άνθρωποι, είναι ήδη μέσα στο πρόγραμμα· μόνο ένα αντίγραφο που ξεκινάς από τον πηγαίο κώδικα το κατεβάζει, την πρώτη φορά που ανοίγεις τα bots, αν δεν έχεις κλείσει τις αυτόματες λήψεις.
- database.lichess.org, storage.lczero.org και huggingface.co (το μοντέλο του Whisper): λήψεις που ζητάς εσύ.
- Η υπηρεσία AI που συνδέεις εσύ: δες «Βοηθός AI».
- lumbrasgigabase.com, chess-results.com, calendar.fide.com και translate.google.com: ανοίγουν στον browser σου μόνο όταν πατάς τους συνδέσμους τους (σελίδα βάσης αναφοράς ή σύνδεσμοι τουρνουά OTB).
- YouTube (Google), Twitch (Amazon) και Kick, μόνο όταν χρησιμοποιείς το πάνελ «Βίντεο»: δεν συνδέεται τίποτα πριν βάλεις εσύ σύνδεσμο βίντεο, ζητήσεις βίντεο από τον Βοηθό AI ή, σε κοινή ανάλυση, πριν πατήσεις «Προβολή» σε βίντεο που μοιράστηκε ο οικοδεσπότης ή συμμετέχων με άδεια επεξεργασίας (ξανά για κάθε νέο βίντεο). Τα βίντεο φορτώνουν απευθείας από το youtube-nocookie.com, το player.twitch.tv ή το player.kick.com, με την πολιτική απορρήτου της εκάστοτε υπηρεσίας (για το YouTube: Πολιτική απορρήτου της Google στο https://policies.google.com/privacy και Όροι χρήσης του YouTube στο https://www.youtube.com/t/terms).

## Λογαριασμοί δοκιμαστικών εκδόσεων

Λογαριασμός από τη δοκιμή των Φίλων πριν από την 3.0.0 σου ζητά να δεχτείς τους όρους και να επιβεβαιώσεις την ηλικία σου πριν συνδεθεί. Μπορείς αντί γι’ αυτό να τον κατεβάσεις ή να τον διαγράψεις, χωρίς αποδοχή.

## Τα δικαιώματά σου

Μπορείς να ζητήσεις πρόσβαση, διόρθωση, διαγραφή, περιορισμό ή φορητότητα των δεδομένων σου και να αντιταχθείς στην επεξεργασία τους. Το Φίλοι → ⋮ → Λήψη των δεδομένων μου δίνει τα στοιχεία του λογαριασμού σου και τα μηνύματα που έγραψες. Για οτιδήποτε άλλο γράψε στη διεύθυνση πιο πάνω. Απαντάμε μέσα σε έναν μήνα. Μπορείς και να υποβάλεις καταγγελία στην Αρχή Προστασίας Δεδομένων Προσωπικού Χαρακτήρα (www.dpa.gr).
