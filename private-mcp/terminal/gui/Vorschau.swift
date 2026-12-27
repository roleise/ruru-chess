import SwiftUI

struct GamePreview: View {
    @ObservedObject var session: Session
    @ViewState private var variantsOnly = false
    private var filtered: [Move] {
        variantsOnly ? session.moves.filter { $0.variants?.isEmpty == false } : session.moves
    }
    var body: some View {
        VStack(spacing: 0) {
            HStack(spacing: 10) {
                VStack(alignment: .leading, spacing: 5) {
                    Text(session.title.isEmpty ? "Partievorschau" : session.title)
                        .font(.headline).lineLimit(2)
                    if !session.moves.isEmpty {
                        let count = session.moves.reduce(0) { $0 + ($1.variants?.count ?? 0) }
                        Text("\(session.moves.count) Halbzüge  ·  \(count) Varianten")
                            .font(.caption).foregroundStyle(.secondary)
                    }
                }
                Spacer()
                Button("Letzte Vorschau") { session.send("Letzte Vorschau") }
                    .disabled(session.busy || !session.connected)
                Menu("Kopie speichern") {
                    ForEach(session.targets, id: \.self) { target in
                        Button(target) { session.send("Speichere die Kopie in " + target) }
                    }
                }.fixedSize().disabled(session.busy || session.moves.isEmpty || session.targets.isEmpty)
            }.padding(.horizontal, 18).padding(.vertical, 16)
            Divider()
            if session.moves.isEmpty {
                VStack(spacing: 12) {
                    Image(systemName: "text.bubble").font(.largeTitle).foregroundStyle(.secondary)
                    Text("Öffne eine Partie im Schachprogramm und starte die Analyse.").font(.headline)
                }.frame(maxWidth: .infinity, maxHeight: .infinity)
            } else {
                HStack(spacing: 0) {
                    VStack(spacing: 0) {
                        Picker("Züge", selection: $variantsOnly) {
                            Text("Alle").tag(false)
                            Text("Varianten").tag(true)
                        }
                        .pickerStyle(.segmented).labelsHidden().padding(10)
                        ScrollViewReader { reader in
                            List(filtered, selection: $session.selection) { move in
                                HStack(spacing: 5) {
                                    Text(move.label).font(.body.monospaced().bold())
                                    Spacer()
                                    if move.variants?.isEmpty == false {
                                        Image(systemName: "arrow.triangle.branch").font(.caption).foregroundStyle(.secondary)
                                    }
                                    Text(move.evaluation).font(.caption.monospacedDigit()).foregroundStyle(.secondary)
                                }.padding(.vertical, 4).tag(move.id).id(move.id)
                            }
                            .listStyle(.plain)
                            .onAppear { if let id = session.selection { reader.scrollTo(id, anchor: .center) } }
                            .onChange(of: session.selection) { _, id in if let id { reader.scrollTo(id) } }
                        }
                    }.frame(width: 188)
                    Divider()
                    if let move = session.moves.first(where: { $0.id == session.selection }) {
                        MoveDetail(move: move, session: session).id(session.previewID.uuidString + "-" + String(move.id))
                    } else {
                        Text("Wähle einen Zug aus.").frame(maxWidth: .infinity, maxHeight: .infinity)
                    }
                }
            }
        }
        .background(surface)
        .onChange(of: session.title) { _, _ in variantsOnly = false }
        .onChange(of: variantsOnly) { _, _ in
            if !filtered.contains(where: { $0.id == session.selection }) { session.selection = filtered.first?.id }
        }
    }
}

struct MoveDetail: View {
    let move: Move
    @ObservedObject var session: Session
    @ViewState private var line: Int?
    @ViewState private var ply = 0
    var body: some View {
        let variants = move.variants ?? []
        let variation = line.map { variants[$0] } ?? []
        let current = line == nil ? move : variation[ply]
        ScrollView {
            VStack(alignment: .leading, spacing: 12) {
                HStack {
                    Text(current.label).font(.title2.bold())
                    if !current.evaluation.isEmpty {
                        Text(current.evaluation).font(.headline.monospacedDigit()).foregroundStyle(accent)
                        Text("aus weißer Sicht").font(.caption).foregroundStyle(.secondary)
                    }
                    Spacer()
                    if line != nil {
                        Button("Hauptlinie") { line = nil; ply = 0 }
                    }
                }
                HStack {
                    Button("Warum dieser Zug?") { session.send("Warum dieser Zug?") }
                    Button("Züge vergleichen") {
                        let alternatives = line == nil ? variants.compactMap { $0.first?.label } : [move.label]
                        session.entry = "Vergleiche " + current.label + " mit " + (alternatives.first ?? "")
                    }
                }.disabled(session.busy || !session.connected)
                HStack(alignment: .top, spacing: 18) {
                    Board(fen: current.fen).frame(width: 216, height: 216)
                    VStack(alignment: .leading, spacing: 8) {
                        Text(line == nil ? "Kommentar" : "Nebenvariante").font(.headline)
                        Text(current.comment.isEmpty ? "Zug \(ply + 1) von \(variation.count)" : current.comment)
                            .font(.body).textSelection(.enabled).fixedSize(horizontal: false, vertical: true)
                    }.frame(maxWidth: .infinity, alignment: .leading)
                }
                if !variants.isEmpty {
                    Divider().padding(.vertical, 3)
                    Text("Varianten").font(.headline)
                    ForEach(variants.indices, id: \.self) { index in
                        Button {
                            line = index
                            ply = 0
                        } label: {
                            HStack {
                                Text(variants[index].map(\.label).joined(separator: " "))
                                    .font(.body.monospaced()).multilineTextAlignment(.leading)
                                Spacer()
                                Image(systemName: "arrow.right.circle")
                            }
                            .padding(10)
                            .background(line == index ? accent.opacity(0.13) : paper, in: RoundedRectangle(cornerRadius: 8))
                        }.buttonStyle(.plain)
                    }
                    if line != nil {
                        HStack {
                            Button("Zurück") { ply -= 1 }.disabled(ply == 0)
                            Text("\(ply + 1) / \(variation.count)").font(.body.monospacedDigit())
                            Button("Weiter") { ply += 1 }.disabled(ply + 1 == variation.count)
                        }
                    }
                }
            }.padding(18).frame(maxWidth: .infinity, alignment: .leading)
        }.onChange(of: current.nodeId) { _, id in
            session.variantNode = line == nil ? nil : id
        }
    }
}

struct Board: View {
    let fen: String
    private let glyphs: [Character: String] = ["p": "♟", "r": "♜", "n": "♞", "b": "♝", "q": "♛", "k": "♚"]
    var body: some View {
        let ranks = fen.split(separator: " ").first?.split(separator: "/") ?? []
        let squares = ranks.flatMap { row in
            row.flatMap { char in Array(repeating: char, count: char.wholeNumberValue ?? 1) }
        }
        Canvas { context, size in
            let cell = size.width / 8
            for index in 0..<64 {
                let x = index % 8, y = index / 8
                let rect = CGRect(x: CGFloat(x) * cell, y: CGFloat(y) * cell, width: cell, height: cell)
                let dark = (x + y) % 2 == 1
                let tile = dark ? Color(red: 0.39, green: 0.58, blue: 0.52) : Color(red: 0.93, green: 0.91, blue: 0.82)
                context.fill(Path(rect), with: .color(tile))
                if squares.count == 64, let symbol = glyphs[Character(squares[index].lowercased())] {
                    let piece = Text(symbol).font(.system(size: cell * 0.83))
                    let point = CGPoint(x: rect.midX, y: rect.midY)
                    if squares[index].isUppercase {
                        for offset in [CGSize(width: -1, height: 0), CGSize(width: 1, height: 0),
                                       CGSize(width: 0, height: -1), CGSize(width: 0, height: 1)] {
                            context.draw(piece.foregroundColor(.black),
                                         at: CGPoint(x: point.x + offset.width, y: point.y + offset.height))
                        }
                        context.draw(piece.foregroundColor(.white), at: point)
                    } else {
                        context.draw(piece.foregroundColor(Color(red: 0.09, green: 0.15, blue: 0.15)), at: point)
                    }
                }
            }
        }
        .clipShape(RoundedRectangle(cornerRadius: 4))
        .accessibilityLabel("Stellung").accessibilityValue(fen)
    }
}

