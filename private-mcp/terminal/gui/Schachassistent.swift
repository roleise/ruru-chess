import SwiftUI
import AppKit

// Use the property wrapper when building with the Command Line Tools alone.
typealias ViewState<Value> = SwiftUI.State<Value>

let accent = Color(red: 0.08, green: 0.43, blue: 0.40)
let paper = Color(nsColor: .textBackgroundColor)
let surface = Color(nsColor: .controlBackgroundColor)

@main
struct Schachassistent: App {
    @StateObject private var session = Session()
    var body: some Scene {
        Window("Schachassistent", id: "main") {
            Workspace(session: session)
                .frame(minWidth: 980, minHeight: 610)
                .onAppear { session.start(session.program) }
                .onDisappear { session.stop() }
                .tint(accent)
        }
        .defaultSize(width: 1170, height: 760)
        .windowResizability(.contentMinSize)
    }
}

struct Workspace: View {
    @ObservedObject var session: Session
    @ViewState private var showTools = false
    var body: some View {
        VStack(spacing: 0) {
            HStack(spacing: 16) {
                Image(systemName: "square.grid.3x3.fill").foregroundStyle(accent).font(.title2)
                Picker("Programm", selection: Binding(get: { session.program }, set: session.start)) {
                    Text("RuruChess").tag("RuruChess")
                    Text("ChessRoller").tag("ChessRoller")
                }
                .pickerStyle(.segmented).labelsHidden().frame(width: 244).disabled(session.busy)
                Spacer()
                if let progress = session.progress {
                    ProgressView(value: progress).frame(width: 132)
                } else if session.busy && session.question == nil {
                    ProgressView().controlSize(.small)
                } else {
                    Circle().fill(session.connected ? accent : Color.orange).frame(width: 7, height: 7)
                }
                Text(session.status).font(.callout.monospacedDigit()).foregroundStyle(.secondary)
                if session.connected {
                    Button { showTools = true } label: {
                        Label("Werkzeuge", systemImage: "square.grid.2x2")
                    }.disabled(session.busy)
                    Button { session.send("Analysiere die aktuelle Partie mit Stockfish. Erkläre Taktik, Spielaufbau und Varianten.") } label: {
                        Label("Partie analysieren", systemImage: "play.fill")
                    }.buttonStyle(.borderedProminent).disabled(session.busy)
                } else {
                    Button("Neu verbinden") { session.start(session.program) }
                }
            }
            .padding(.horizontal, 20).frame(height: 60).background(surface)
            Divider()
            HSplitView {
                Dialogue(session: session).frame(minWidth: 310, idealWidth: 365, maxWidth: 480)
                GamePreview(session: session).frame(minWidth: 620)
            }
        }
        .sheet(isPresented: $showTools) { Tools(session: session, presented: $showTools) }
        .sheet(item: $session.question) { question in
            Approval(session: session, question: question)
                .interactiveDismissDisabled()
        }
    }
}

struct Dialogue: View {
    @ObservedObject var session: Session
    @FocusState private var focused: Bool
    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack {
                Text("Dialog").font(.title3.bold())
                Spacer()
                Button("Hilfe") { session.send("Hilfe") }.buttonStyle(.plain)
                    .foregroundStyle(accent).disabled(!session.connected || session.busy)
            }.padding(18)
            Divider()
            ScrollViewReader { reader in
                ScrollView {
                    LazyVStack(alignment: .leading, spacing: 15) {
                        if session.messages.isEmpty {
                            Text("Was möchtest du zur Partie wissen?").font(.headline)
                            ForEach(["Wer hat die weißen Steine vor sich?", "Analysiere Vollzüge 5 bis 7 mit Stockfish",
                                     "Welche Programme kann ich fürs Rechnen einsetzen?"], id: \.self) { example in
                                Button { session.send(example) } label: {
                                    HStack {
                                        Text(example).multilineTextAlignment(.leading)
                                        Spacer()
                                        Image(systemName: "arrow.up.right")
                                    }.padding(10).background(surface, in: RoundedRectangle(cornerRadius: 8))
                                }.buttonStyle(.plain).disabled(!session.connected || session.busy)
                            }
                        }
                        ForEach(session.messages) { message in
                            VStack(alignment: .leading, spacing: 5) {
                                Text(message.user ? "Du" : session.program)
                                    .font(.caption.bold()).foregroundStyle(message.user ? accent : Color.secondary)
                                Text(message.text).font(.body).textSelection(.enabled).fixedSize(horizontal: false, vertical: true)
                            }
                            .padding(11).frame(maxWidth: .infinity, alignment: .leading)
                            .background(message.user ? accent.opacity(0.10) : surface, in: RoundedRectangle(cornerRadius: 9))
                            .id(message.id)
                        }
                    }.padding(18)
                }.onChange(of: session.messages.last?.id) { _, last in
                    if let last { reader.scrollTo(last, anchor: .bottom) }
                }
            }
            Divider()
            HStack(spacing: 9) {
                TextField("Frage oder Schachbefehl", text: $session.entry)
                    .textFieldStyle(.roundedBorder).focused($focused)
                    .onSubmit { session.submit() }
                Button { session.submit() } label: { Image(systemName: "arrow.up").font(.headline) }
                    .buttonStyle(.borderedProminent).help("Senden").accessibilityLabel("Senden")
                    .disabled(session.entry.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
            }
            .controlSize(.large).padding(16).disabled(!session.connected || session.busy)
            .onChange(of: session.busy) { _, busy in if !busy { focused = true } }
        }.background(paper)
    }
}

struct Tools: View {
    @ObservedObject var session: Session
    @Binding var presented: Bool
    @ViewState private var search = ""
    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            HStack {
                Text("\(session.tools.count) Schachfunktionen").font(.title2.bold())
                Spacer()
                Button("Schließen") { presented = false }.keyboardShortcut(.cancelAction)
            }
            TextField("Werkzeugname filtern", text: $search).textFieldStyle(.roundedBorder)
            List(session.tools.filter { search.isEmpty || $0.name.localizedCaseInsensitiveContains(search) }) { tool in
                HStack {
                    Text(tool.name).font(.body.monospaced())
                    if tool.protected { Image(systemName: "lock.fill").foregroundStyle(.secondary).help("Manuelle Freigabe") }
                    Spacer()
                    Button("Schema") {
                        presented = false
                        session.send("Schema " + tool.name)
                    }
                    Button("Einsetzen") {
                        session.entry = "Werkzeug " + tool.name + " "
                        presented = false
                    }
                }
            }
            Text("Das Schloss kennzeichnet eine Aktion mit manueller Freigabe.").font(.callout).foregroundStyle(.secondary)
        }.padding(22).frame(width: 620, height: 520)
    }
}

struct Approval: View {
    @ObservedObject var session: Session
    let question: Question
    @ViewState private var response = ""
    var body: some View {
        VStack(alignment: .leading, spacing: 15) {
            Label(question.code == nil ? "Rückfrage" : "Manuelle Freigabe", systemImage: question.code == nil ? "questionmark.circle" : "lock")
                .font(.title2.bold())
            ScrollView {
                Text(question.text).font(.body).textSelection(.enabled).frame(maxWidth: .infinity, alignment: .leading)
            }.frame(maxHeight: 290)
            if let code = question.code {
                Text("Zum Ausführen den einmaligen Code eingeben").foregroundStyle(.secondary)
                Text(code).font(.title3.monospaced().bold()).textSelection(.enabled)
            }
            TextField(question.code == nil ? "Antwort" : "Freigabe mit Code", text: $response)
                .textFieldStyle(.roundedBorder).controlSize(.large)
            HStack {
                Button("Abbrechen") { session.answer(question.id, "") }.keyboardShortcut(.cancelAction)
                Spacer()
                Button(question.code == nil ? "Antworten" : "Freigeben") { session.answer(question.id, response) }
                    .buttonStyle(.borderedProminent).keyboardShortcut(.defaultAction)
                    .disabled(response.isEmpty || (question.code != nil && response != question.code))
            }
        }.padding(24).frame(width: 570)
    }
}

