# Ruru Chess σε Linux και macOS — χάρτης

Η εφαρμογή είναι Node.js + React (+ Electron για τα παράθυρα), άρα τρέχει κατά βάση παντού. Εδώ καταγράφονται τα σημεία
που σήμερα δουλεύουν **μόνο στα Windows**, τι κάνουν, τι θα τα αντικαταστήσει και με ποια σειρά. Οι γραμμές αντιστοιχούν
στον κώδικα της Συνεδρίας 7 (Δεκέμβριος 2026).

## Έτοιμα (Συνεδρία 7)

| Τι | Πού | Linux / macOS |
|---|---|---|
| Λήψη Stockfish | `src/server/downloads.ts` (`stockfishAssets`, `extractArchive`, `findStockfishBinary`, `makeExecutable`) | αρχείο ανά λειτουργικό/αρχιτεκτονική (`linux-*-universal.tar.gz`, `macos-universal.tar.gz`, παλιά `ubuntu-*.tar` / `macos-*.tar`), αποσυμπίεση με το `tar` του συστήματος, `chmod 755`, στο macOS αφαίρεση `com.apple.quarantine` |
| Lc0 (Leela / Maia) | `src/server/lc0.ts` (`findSystemLc0`, `lc0Rel`, `lc0DownloadBytes`), `src/web/components/Lc0Install.tsx` | επίσημο εκτελέσιμο υπάρχει μόνο για Windows: χρησιμοποιείται το `lc0` του συστήματος (PATH, `/opt/homebrew/bin`, `/usr/local/bin`, `/usr/bin`, `/usr/games`) και κατεβαίνουν μόνο δίκτυο + Maia· αλλιώς οδηγία (`brew install lc0` / διανομή) |
| Εύρεση μηχανών | `src/server/engine.ts` (`discoverEngines`) | `/usr/games`, `/usr/bin`, `/usr/local/bin`, `/opt/homebrew/bin`, `~/.local/bin`, `~/Downloads`· εκτελέσιμα (X_OK), μέσω συνδέσμων, χωρίς διπλά (realpath) |
| Κρασάρισμα μηχανής | `src/server/engine.ts` (`UciEngine`) | `SIGILL` αναγνωρίζεται όπως το `0xC000001D` των Windows |

## Έτοιμα (Συνεδρία 8)

| Τι | Πού | Linux / macOS |
|---|---|---|
| Φάκελοι δεδομένων (§3) | `src/server/rename.ts` (`localAppDataDir`, `documentsDir`, `xdgUserDir`), `src/server/paths.ts` (`quickFolders`, `migrateAppDir`) | τοπικά δεδομένα: Linux `$XDG_DATA_HOME` (μόνο απόλυτο) αλλιώς `~/.local/share`, macOS `~/Library/Application Support`· εκτός Windows το `LOCALAPPDATA` αγνοείται (π.χ. από WSLENV). Έγγραφα, Επιφάνεια εργασίας, Λήψεις στο Linux από το `user-dirs.dirs` (και ελληνικά ονόματα, π.χ. `~/Έγγραφα`), αλλιώς τα αγγλικά. Η μεταφορά από το `%APPDATA%\SkakiBase` μόνο στα Windows. Ακολουθούν αυτόματα `browser.ts`, `about.ts`, `books/ppocr.ts`, `vlm.ts`, `diagramnet.ts`, `scanpack.ts` και η cache του EPUB |
| Browser τύπου Chromium (§1, §4) | `src/server/desktop.ts` (`findChromium`), `src/server/window.ts` (`openAppWindow`), `src/server/books/epub2pdf.ts` (`findPdfBrowser`) | Edge / Chrome / Chromium: macOS σε `/Applications` και `~/Applications`, Linux στο PATH (μόνο απόλυτοι φάκελοι, με δικαίωμα εκτέλεσης, τα snap τελευταία)· χωρίς τέτοιον browser το παράθυρο ανοίγει με `open` / `xdg-open` |
| Εξωτερικοί σύνδεσμοι (§1) | `src/server/desktop.ts` (`openUrlCommand`, `spawnDetached`), `src/server/window.ts` (`openExternal`), `src/server/watch.ts` (σύνδεση Lichess) | `open` / `xdg-open`, μόνο `http:` / `https:`· ένα πρόγραμμα που λείπει γράφεται στο log και δεν ρίχνει τον server· η σύνδεση Lichess περνά από το `openExternal` (με Electron από το Electron) |
| `userData` του Electron (§3) | `electron/main.cjs` 42–46 | δεν χρειάστηκε αλλαγή: αλλού η προεπιλογή του Electron (`…/Ruru Chess`, άλλος φάκελος από τον `…/Ruru` του server) |
| Διάλογοι αρχείων (§2) | `src/server/fileDialog.ts` (`fileDialog`, `zenityArgs`, `kdialogArgs`, `osascriptArgs`, `ensureExt`), `src/server/window.ts` (`askHost`), `electron/main.cjs` (`showFileDialog`) | με Electron (και στα Windows) `dialog.showOpenDialog` / `showSaveDialog` πάνω στο παράθυρο: μέσω IPC όταν το Electron ξεκίνησε τον server, αλλιώς μέσω `/api/window/host` + `POST /api/window/host/reply`, μόνο αν ο host δηλώνει `X-Ruru-Host-Caps` (ένα παλιό Electron όχι: τότε ο διάλογος του λειτουργικού)· χωρίς Electron: Windows PowerShell όπως πριν, Linux `zenity` (ή `kdialog`, πρώτο στο KDE), macOS `osascript` με σταθερό script και τις τιμές ως ορίσματα. Φίλτρα από τη μία πηγή (στο Linux και με κεφαλαία, χωρίς φίλτρο για τις μηχανές εκτός Windows), κατάληξη αποθήκευσης όπου λείπει |
| «Εμφάνιση στον φάκελο» (§2) | `src/server/api.ts` (`/api/open-folder`), `src/server/fileDialog.ts` (`revealCommand`), `electron/main.cjs` (`showItem`) | Electron `shell.showItemInFolder` (φάκελος: `openPath` σε Windows / Linux)· αλλιώς `open -R` (macOS, και για πακέτα `.app`), `xdg-open <φάκελος>` (Linux, ποτέ στο ίδιο το αρχείο) |
| Λίστα φακέλων του «Άνοιγμα» | `src/server/fileDialog.ts` (`listFolder`, `/api/fs/list`) | χωρίς φάκελο η ρίζα `/` (στα Windows οι δίσκοι), χωρίς «Πάνω» από εκεί |
| Electron εκτός Windows (§6) | `electron/main.cjs` (`BUNDLED_NODE`, `nodeExecutable`, `ICON_PATH`, μενού) | Node: `node/bin/node`, αλλιώς του συστήματος (και `/opt/homebrew/bin`, `/usr/local/bin`, γιατί από το Finder δεν υπάρχει το PATH του shell)· εικονίδιο `public/icon.png`· στο macOS μενού εφαρμογής και Επεξεργασίας (Cmd+C/V/X/A/Z/Q) |

## Έτοιμα (Συνεδρία 9)

| Τι | Πού | Linux / macOS |
|---|---|---|
| 7-Zip | `src/server/db/importer.ts` (`sevenZipPath`), `vendor/7zip`, `tests/sevenZip.test.ts` | τα επίσημα αρχεία 26.06, ένας φάκελος για κάθε σύστημα (`win-x64/7za.exe`, `linux-*/7zzs`, `mac-*/7zz`)· κάθε πακέτο παίρνει μόνο τον δικό του. Εκτός Windows μία φορά `chmod 755` αν λείπει το `X_OK` (σε εγκατάσταση μόνο για ανάγνωση το σφάλμα το δίνει το `spawn`) |
| `npm run smoke` / `npm run e2e` | `scripts/smoke.mjs`, `scripts/e2e.mjs` | ο server παίρνει και `XDG_DATA_HOME` / `XDG_CONFIG_HOME` μέσα στο προσωρινό «σπίτι» (εκτός από `HOME`)· το e2e δοκιμάζει Edge → Chrome → `findChromium()`, χωρίς λήψη browser |
| Τεστ με φακέλους δεδομένων | `tests/ruruDirs.test.ts`, `tests/rename.test.ts`, `tests/browserMaximize.test.ts` | ο τοπικός φάκελος από το `localAppDataDir()` (όχι σκληρά `…/Local`), με ψεύτικα `HOME` / `XDG_*` |

## Έτοιμα (Συνεδρία 10)

| Τι | Πού | Linux / macOS |
|---|---|---|
| OCR των Windows (§4) | `src/server/books/ocr.ts` (`winOcrAvailable`, guard στον `WinOcr`), `src/server/books/pdf.ts` | δεν ξεκινά ποτέ `powershell.exe` (ούτε για OCR ούτε για απόδοση σελίδων `Windows.Data.Pdf`)· οι σκαναρισμένες σελίδες (εικόνα σε όλη τη σελίδα, από το pdf.js) διαβάζονται μόνο με τον αναγνώστη PP-OCR· σελίδες με κείμενο-«σκουπίδια» μένουν χωρίς κείμενο (όπως στα Windows όταν η απόδοση αποτυγχάνει), τα βιβλία με χαλασμένες κινήσεις κρατούν το κείμενο του PDF. Απόδοση σελίδων με pdf.js + `@napi-rs/canvas`: όχι ακόμη |
| Σφάλμα σκαναρισμένου PDF (§4) | `src/server/books/import.ts` (`scannedNoTextError`, `errorCode`), `src/web/windows/BooksWindow.tsx` | χωρίς αναφορά στο OCR των Windows: «χρειάζεται ο αναγνώστης σκαναρισμένων, που δεν είναι εγκατεστημένος» ή «ο αναγνώστης δεν βρήκε κείμενο», στα ελληνικά ή αγγλικά· στα Windows το ίδιο μήνυμα με πριν |
| Πακέτο σκαναρισμένων (§4) | `src/server/books/scanpack.ts` (`SCAN_PACKS`, `packTarget`, `scanPackFor`, `nativeFiles`, `prepareNative`), `src/web/books/ScanPack.tsx`, `scripts/make-scan-pack.mjs --target` | πίνακας `win32-x64` / `linux-x64` / `linux-arm64` / `darwin-arm64` / `darwin-x64`, σήμερα αρχείο μόνο για `win32-x64` (το `KNIGHTBASE_SCANPACK_URL` ισχύει για όποιο έχει). Χωρίς αρχείο: `supported: false` + `target` στο API, 409 στη λήψη, ήπια σημείωση στο «Διάλεξε PDF…» (στην κάρτα του βιβλίου τίποτα, το σφάλμα λέει ήδη τι λείπει)· ένα πακέτο που υπάρχει ήδη δουλεύει και δείχνεται «εγκατεστημένο». Κανένας έλεγχος VC++ εκτός Windows. Μετά την αποσυμπίεση `chmod 755` στα `.node` / `.so*` / `.dylib` (όχι σε συνδέσμους) και στο macOS `xattr -dr com.apple.quarantine` μία φορά στο `ocr/ppocr`. Το `darwin-x64` δεν γίνεται: το onnxruntime-node 1.31.1 δεν έχει βιβλιοθήκη για Mac με Intel |

Μένουν για το §4: τα zip `linux-x64` / `linux-arm64` / `darwin-arm64` (`make-scan-pack.mjs --target`, ανέβασμα σε έκδοση και τα
`bytes` / `sha256` στο `SCAN_PACKS`) και δοκιμή σε πραγματικό Linux / macOS (στο macOS με υπογεγραμμένη εφαρμογή ίσως
χρειαστεί και `disable-library-validation` για τις βιβλιοθήκες του πακέτου, βλ. §6).

## Έτοιμα (Συνεδρία 11, Μέρος Α: macOS)

| Τι | Πού | macOS |
|---|---|---|
| Πακέτο `.app` + `.dmg` (§6) | `scripts/make-release-mac.mjs` (`--draft`, `--arch arm64\|x64`), `scripts/mac-release-lib.mjs` (καθαρές συναρτήσεις), `tests/macRelease.test.ts` | χωρίς electron-builder: `Electron.app` με `ditto` → `Ruru Chess.app`, εκτελέσιμο `Contents/MacOS/Ruru Chess`, `Info.plist` (μετά από `plutil -convert xml1`, έλεγχος `plutil -lint`): όνομα, `com.ruruchess.ruru`, έκδοση, macOS 12+, μικρόφωνο / κάμερα. Οι `Electron Helper*.app` κρατούν όνομα και εκτελέσιμο (το Electron τα βρίσκει έτσι), αλλάζουν μόνο ταυτότητα και όνομα στο plist. Η εφαρμογή στο `Contents/Resources/app` (= `APP_ROOT`, όλο το `package.json` + `"main": "electron/main.cjs"`), Node 24.22.1 στο `node/bin/node` (με SHA-256), `vendor/7zip/mac-<arch>` με `0755`, μόνο τα runtime `node_modules` (`ts-fsrs`, `pdfjs-dist`), ίδιος έλεγχος για προσωπικά αρχεία (και `FEATURES.md`, `RELEASE.md`, `.env`). `Ruru.icns` από το `installer/icon-1024.png` (αλλιώς από τα PNG του `Ruru.ico`) με `sips` + `iconutil`. `Ruru-Chess-macOS-<arch>.dmg` (UDZO) με σύνδεσμο `Applications`, `ΔΙΑΒΑΣΕ ΜΕ.txt` / `README.txt` (με το `xattr -cr`) και `SHA256SUMS.txt` |
| Υπογραφή (§6) | `scripts/make-release-mac.mjs`, `installer/entitlements.mac.plist` | από μέσα προς τα έξω, χωρίς `codesign --deep`: 7-Zip → helpers → `Ruru Chess.app`, στο τέλος `codesign --verify --deep --strict`. Χωρίς πιστοποιητικό ad-hoc (το `node` κρατά την υπογραφή του Node.js, τα `.framework` υπογράφονται μόνο αν η δική τους δεν στέκει). Με `APPLE_SIGN_IDENTITY`: και `node` και όλα τα `.framework`, hardened runtime + entitlements (JIT, μνήμη V8, `disable-library-validation` για το ScanPack, μικρόφωνο, κάμερα), υπογραφή του `.dmg` και notarization με `notarytool` + `stapler` αν δοθεί `APPLE_NOTARY_PROFILE` ή `APPLE_ID` / `APPLE_TEAM_ID` / `APPLE_APP_PASSWORD` (αδοκίμαστο ώσπου να υπάρξει πιστοποιητικό) |
| Electron στο macOS (§6) | `electron/main.cjs` (μενού, `focusMainWindow`) | μενού Παράθυρο (Cmd+M, Cmd+W, «Όλα μπροστά»)· κλικ στο Dock (`activate`) φέρνει μπροστά το κύριο παράθυρο ή ανοίγει ένα. Τα `ROOT`, `BUNDLED_NODE`, `SERVER_ENTRY` δουλεύουν όπως είναι από το `Contents/Resources/app/electron/main.cjs`· ο server μόνο διαβάζει από το `APP_ROOT`, άρα τρέχει και από `/Applications` μόνο για ανάγνωση |
| Ενημέρωση ανά πλατφόρμα (§5) | `src/server/about.ts` (`releaseFiles(…, platform, arch)`), `tests/update.test.ts` | το «Λήψη» δίνει το πακέτο της πλατφόρμας: Windows το zip (και ο εγκαταστάτης με ένα κουμπί όπως πριν), macOS `Ruru-Chess-macOS-<arch>.dmg`, Linux `Ruru-Chess-Linux-<arch>.AppImage`· ποτέ το zip των Windows εκτός Windows, και χωρίς πακέτο για την πλατφόρμα η σελίδα της έκδοσης |
| Δοκιμή σε πραγματικό Mac | `.github/workflows/mac-package-test.yml`, `scripts/mac-package-check.mjs` | `workflow_dispatch` (arm64 στο `macos-latest`, x64 στο `macos-15-intel`) ή push σε `ci/mac-*`: `.dmg` → mount → `codesign --verify`, `+x`, εκκίνηση του `Ruru Chess.app` με δικό του `HOME` και θύρα 4751, έλεγχος ότι ο server τρέχει με το Node του `.app`, `/api/library`, `/api/otb/tournaments`, `/api/update` (`.dmg`, όχι zip), αποσυμπίεση zip με το 7-Zip του `.app`, screenshot (Chrome + `screencapture`), `SIGTERM` και κλειστή θύρα, artifacts για 7 μέρες |

## Έτοιμα (Συνεδρία 11, Μέρος Β: Linux)

| Τι | Πού | Linux |
|---|---|---|
| Πακέτα `.AppImage` + `.deb` (§6) | `scripts/make-release-linux.mjs` (`--draft`, `--arch x64\|arm64`), `scripts/linux-release-lib.mjs`, `tests/linuxRelease.test.ts` | χωρίς electron-builder: Electron runtime με `ruru-chess`, `resources/app` (= `APP_ROOT`, όλος ο κώδικας GPL + `vendor/7zip/linux-<arch>/7zzs` `0755` + runtime `node_modules` `ts-fsrs`, `pdfjs-dist` + ενσωματωμένο Node 24.22.1 με SHA-256), εικονίδια hicolor 16–256 px από το `Ruru.ico`, έγκυρο `.desktop` (`StartupWMClass=Ruru Chess`), `AppRun` & `/usr/bin/ruru-chess` με έξυπνο έλεγχο sandbox/AppArmor (Ubuntu 24.04), `DEBIAN/control` με εναλλακτικές `t64` (`libgtk-3-0 \| libgtk-3-0t64`, `libasound2 \| libasound2t64`), `DEBIAN/postinst` (`chrome-sandbox` 4755 root:root), `appimagetool` 1.9.1 με καρφωμένο SHA-256 και `SHA256SUMS.txt` |
| Δοκιμή σε πραγματικό Linux | `.github/workflows/linux-package-test.yml`, `scripts/linux-package-check.mjs` | `workflow_dispatch` ή push σε `ci/linux-*`: χτίζει `.AppImage` + `.deb`, τρέχει πλήρη έλεγχο στο `.AppImage` υπό `xvfb-run` (Node 24, API, 7-Zip, Stockfish, PDF/EPUB IPC, Τακτική, Σκακιέρα με drag κίνηση, screenshots, 0 JS errors) και εγκαθιστά πραγματικά το `.deb` με `apt-get install`, ελέγχει `chrome-sandbox` 4755, `desktop-file-validate`, ζωντανή εκκίνηση `/usr/bin/ruru-chess`, `SIGTERM` και καθαρή απεγκατάσταση `dpkg -r` |

## Μένουν (μόνο Windows σήμερα)

Προτεραιότητα: **Α** = χωρίς αυτό η εφαρμογή δεν ανοίγει / δεν δουλεύει βασική λειτουργία· **Β** = λειτουργία που λείπει· **Γ** = διανομή.

### 1. Παράθυρα και σύνδεσμοι — έγινε (Συνεδρία 8)

Βλ. «Έτοιμα (Συνεδρία 8)». Το `runInstaller` (`src/server/window.ts`) πήγε στο §5.

### 2. Διάλογοι αρχείων και «Άνοιγμα φακέλου» — έγινε (Συνεδρία 8)

Βλ. «Έτοιμα (Συνεδρία 8)». Μένει η δοκιμή σε πραγματικό Linux / macOS (zenity, kdialog, osascript, Electron).

### 3. Φάκελοι δεδομένων — έγινε (Συνεδρία 8)

Βλ. «Έτοιμα (Συνεδρία 8)».

### 4. Βιβλία (σκαναρισμένα PDF, OCR) — έγινε (Συνεδρία 10)

Βλ. «Έτοιμα (Συνεδρία 10)». Μένουν τα zip του πακέτου για Linux / macOS (ανέβασμα) και η δοκιμή σε πραγματικό
Linux / macOS. Οι φάκελοι των `ppocr.ts`, `vlm.ts`, `diagramnet.ts` και ο headless browser του `epub2pdf.ts` έγιναν στη
Συνεδρία 8 (§3, §1). Το μοντέλο `vlm.ts` δουλεύει μόνο μαζί με το OCR των Windows (θέσεις λέξεων), άρα μόνο στα Windows.

### 5. Ενημέρωση εφαρμογής — Γ

| Αρχείο | Γραμμές | Σήμερα | Linux / macOS |
|---|---|---|---|
| `src/server/about.ts` | `INSTALLED`, `releaseFiles`, `launch` | «εγκατεστημένη» = υπάρχει `unins000.exe` (Inno Setup)· κατεβάζει και τρέχει `Ruru-Chess-Setup-<έκδοση>.exe /SILENT` | εκεί `INSTALLED` είναι false: το «Λήψη» ανοίγει το `.dmg` / AppImage της πλατφόρμας (έγινε, Συνεδρία 11). Μένει ενημέρωση με ένα κουμπί (π.χ. αντικατάσταση του `.app` από το `.dmg`, AppImageUpdate), μόνο αφού υπάρξει notarization στο macOS |
| `src/server/window.ts` | `runInstaller` | τρέχει το `Ruru-Chess-Setup.exe` (χωρίς Electron από τον server) | δεν καλείται εκεί (όπως το `about.ts`)· αργότερα μαζί με AppImage / `.dmg` |

### 6. Διανομή και εκκίνηση — Γ

| Αρχείο | Γραμμές | Σήμερα | Linux / macOS |
|---|---|---|---|
| `electron/main.cjs` | `BUNDLED_NODE`, `ICON_PATH`, `applyTaskbarDetails` | `Ruru.ico`, `Ruru.exe`, ενσωματωμένο `node/node.exe`, `setAppDetails` της γραμμής εργασιών | macOS έγινε (Συνεδρία 11: `node/bin/node` μέσα στο `.app`, `Ruru.icns`, μενού Παράθυρο, Dock)· Linux: `node/bin/node` στο AppImage |
| `scripts/make-release.mjs` | 1–6, 29–61, 158–204 | `node.exe` win-x64, 7-Zip μόνο `vendor/7zip/win-x64`, `electron.exe` → `Ruru.exe` με `rcedit`, Inno Setup (`ISCC.exe`) | macOS: ξεχωριστό `scripts/make-release-mac.mjs` (Συνεδρία 11, ad-hoc υπογραφή· notarization όταν υπάρξει Apple Developer ID). Μένει Linux: AppImage / `.deb` με `7zip-bin/linux/<arch>` εκτελέσιμο |
| `installer/Ruru.iss`, `installer/Greek.isl` | όλο | εγκαταστάτης Inno Setup (μόνο Windows) | δεν χρειάζεται εκεί |
| `Ruru.cmd`, `Ruru.vbs`, `scripts/open-dev.vbs`, `scripts/make-shortcut.ps1` | όλο | εκκίνηση / συντομεύσεις στα Windows | `.app` (macOS, έγινε)· μένει `.desktop` αρχείο (Linux) |

### Μικρά (δεν εμποδίζουν)

- `src/server/downloads.ts` — η βάση αναφοράς αναζητείται και στο `~/OneDrive/Downloads`· σε Linux/macOS απλώς δεν υπάρχει.
- `src/server/lc0.ts` (`lc0Rel`) — η σχετική διαδρομή βαρών υπάρχει μόνο για την κωδικοσελίδα ANSI των Windows· αλλού απόλυτη.
- ~~`src/server/db/importer.ts` (`sevenZipPath`) — `chmod +x` του `7za` στην πρώτη χρήση~~ — έγινε (Συνεδρία 9, βλ.
  «Έτοιμα (Συνεδρία 9)»). Μένει το πακέτο εφαρμογής (§6) να κρατά το δικαίωμα εκτέλεσης, γιατί εκεί ο φάκελος είναι
  συνήθως μόνο για ανάγνωση.

## Προτεινόμενη σειρά

1. ~~**§3 φάκελοι δεδομένων**~~ — έγινε (Συνεδρία 8).
2. ~~**§1 + §2 παράθυρα, σύνδεσμοι, διάλογοι**~~ — έγιναν (Συνεδρία 8: `desktop.ts`, `fileDialog.ts`, Electron IPC).
3. **Δοκιμή σε πραγματικό Linux (π.χ. WSL ή VM) και macOS**: εκκίνηση, βάση, παρτίδα, Stockfish λήψη + ανάλυση, Lc0 με
   `lc0` του συστήματος.
4. ~~**§4 βιβλία**: κρύψιμο του OCR των Windows, πακέτα PP-OCR ανά λειτουργικό~~ — έγινε (Συνεδρία 10)· μένει το
   ανέβασμα των zip για Linux / macOS.
5. **§6 + §5 διανομή και ενημέρωση**: ~~`.dmg` και η ενημέρωση για αυτό~~ — έγινε για macOS (Συνεδρία 11, Μέρος Α)·
   μένουν AppImage / `.deb` (Linux), Apple notarization (με Developer ID) και τα zip του ScanPack (§4).

Μετά τη Συνεδρία 11 (Μέρος Α) μένουν: η πρώτη εκτέλεση του `mac-package-test.yml` (push σε `ci/mac-*` ή με το χέρι) και η
δοκιμή σε πραγματικό Linux / macOS (3), το πακέτο Linux (5), το notarization του macOS και τα zip του ScanPack.
