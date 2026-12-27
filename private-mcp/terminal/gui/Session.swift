import Foundation
import SwiftUI

struct Move: Decodable, Identifiable {
    let id: Int
    let nodeId: Int
    let label, evaluation, comment, fen: String
    let alternative: String?
    let variants: [[Move]]?
}

struct Tool: Decodable, Identifiable {
    let name: String
    let protected: Bool
    var id: String { name }
}

struct Event: Decodable {
    let type: String
    let text, title, stage, code: String?
    let id, done, total: Int?
    let moves: [Move]?
    let tools: [Tool]?
    let targets: [String]?
}

struct Question: Identifiable {
    let id: Int
    let text: String
    let code: String?
}

struct Message: Identifiable {
    let id = UUID()
    let text: String
    let user: Bool
}

@MainActor
final class Session: ObservableObject {
    @Published private(set) var program = "RuruChess"
    @Published private(set) var messages: [Message] = []
    @Published private(set) var title = ""
    @Published private(set) var moves: [Move] = []
    @Published private(set) var previewID = UUID()
    @Published private(set) var tools: [Tool] = []
    @Published private(set) var targets: [String] = []
    @Published private(set) var connected = false
    @Published private(set) var busy = false
    @Published private(set) var status = "Verbindung wird aufgebaut"
    @Published private(set) var progress: Double?
    @Published var question: Question?
    @Published var entry = ""
    @Published var selection: Int? {
        didSet { variantNode = nil }
    }
    @Published var variantNode: Int?
    private var worker: Process?
    private var input: FileHandle?
    private var generation = UUID()
    private var histories: [String: [Message]] = [:]
    private var loadingPreview = false
    private var loadingTargets = false

    func start(_ name: String) {
        guard !busy else { return }
        if name != program {
            histories[program] = messages
            messages = histories[name] ?? []
        }
        stop()
        program = name
        title = ""
        moves = []
        selection = nil
        entry = ""
        targets = []
        tools = []
        status = "Verbindung wird aufgebaut"
        let process = Process()
        let stdin = Pipe(), stdout = Pipe()
        let resources = Bundle.main.resourceURL!
        let app = Bundle.main.bundleURL.deletingLastPathComponent()
        let shared = app.appendingPathComponent("Schach-Terminal/Entwuerfe")
        let home = FileManager.default.homeDirectoryForCurrentUser
        let drafts = FileManager.default.fileExists(atPath: shared.path) ? shared :
            home.appendingPathComponent("Documents/Schachassistent/Entwuerfe")
        process.executableURL = URL(fileURLWithPath: "/Applications/Schach/Ruru Chess.app/Contents/Resources/app/node/bin/node")
        process.arguments = [resources.appendingPathComponent("gui/bridge.mjs").path, name]
        process.environment = ["HOME": home.path, "LANG": "de_DE.UTF-8",
                               "PATH": "/opt/homebrew/bin:/usr/bin:/bin", "SCHACH_DRAFTS": drafts.path]
        process.standardInput = stdin
        process.standardOutput = stdout
        process.standardError = FileHandle.nullDevice
        let current = generation
        do {
            try process.run()
            worker = process
            input = stdin.fileHandleForWriting
        } catch {
            fail(error.localizedDescription)
            return
        }
        let reader = stdout.fileHandleForReading
        DispatchQueue.global(qos: .userInitiated).async { [weak self] in
            var data = Data()
            var buffer = [UInt8](repeating: 0, count: 16384)
            while true {
                let count = Darwin.read(reader.fileDescriptor, &buffer, buffer.count)
                if count < 0 && errno == EINTR { continue }
                if count <= 0 { break }
                data.append(contentsOf: buffer.prefix(count))
                while let newline = data.firstIndex(of: 10) {
                    let line = Data(data[..<newline])
                    data.removeSubrange(...newline)
                    let event = try? JSONDecoder().decode(Event.self, from: line)
                    DispatchQueue.main.async { [weak self] in
                        guard let self, self.generation == current else { return }
                        if let event { self.receive(event) }
                        else { self.fail("Ungültige Antwort des Assistenten.") }
                    }
                }
            }
            DispatchQueue.main.async { [weak self] in
                guard let self, self.generation == current, self.worker != nil else { return }
                self.fail("Verbindung beendet. Bitte den MCP-Server prüfen.")
            }
        }
    }

    func stop() {
        generation = UUID()
        try? input?.close()
        input = nil
        worker = nil
        connected = false
        busy = false
        question = nil
        progress = nil
        loadingPreview = false
        loadingTargets = false
    }

    private func fail(_ text: String) {
        stop()
        status = "Verbindung unterbrochen"
        append(text)
    }

    private func append(_ text: String, user: Bool = false) {
        messages.append(Message(text: text, user: user))
        if messages.count > 60 { messages.removeFirst(messages.count - 60) }
    }

    private func receive(_ event: Event) {
        switch event.type {
        case "ready":
            connected = true
            tools = event.tools ?? []
            loadingPreview = true
            send("Letzte Vorschau", silent: true)
        case "preview":
            previewID = UUID()
            title = event.title ?? ""
            moves = event.moves ?? []
            selection = moves.first(where: { $0.variants?.isEmpty == false })?.id ?? moves.first?.id
        case "message":
            if !loadingPreview && !loadingTargets, let text = event.text { append(text) }
        case "error":
            if let text = event.text, !loadingPreview || !text.contains("noch kein Entwurf") { append(text) }
        case "failure":
            fail(event.text ?? "MCP-Server nicht erreichbar.")
        case "targets":
            targets = event.targets ?? []
        case "question":
            guard let id = event.id, let text = event.text else { return }
            question = Question(id: id, text: text, code: event.code)
            status = event.code == nil ? "Antwort erforderlich" : "Freigabe erforderlich"
        case "progress":
            guard let total = event.total, let done = event.done, total > 0 else { return }
            status = "\(event.stage ?? "Analyse")  \(done) / \(total)"
            progress = Double(done) / Double(total)
        case "done":
            busy = false
            if loadingPreview {
                loadingPreview = false
                loadingTargets = true
                send("Ziele", silent: true)
                return
            }
            loadingTargets = false
            status = "Bereit"
            progress = nil
        default: break
        }
    }

    func send(_ text: String, silent: Bool = false) {
        let value = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard connected, !busy, !value.isEmpty else { return }
        if !silent { append(value, user: true) }
        busy = true
        status = "Anfrage läuft"
        var request: [String: Any] = ["type": "command", "text": value]
        if let node = variantNode ?? moves.first(where: { $0.id == selection })?.nodeId {
            request["nodeId"] = node
        }
        write(request)
    }

    func submit() {
        let value = entry
        entry = ""
        send(value)
    }

    func answer(_ id: Int, _ value: String) {
        guard question?.id == id else { return }
        question = nil
        status = "Anfrage läuft"
        write(["type": "reply", "id": id, "text": value])
    }

    private func write(_ message: [String: Any]) {
        do {
            var data = try JSONSerialization.data(withJSONObject: message)
            data.append(10)
            try input?.write(contentsOf: data)
        } catch { fail(error.localizedDescription) }
    }
}

