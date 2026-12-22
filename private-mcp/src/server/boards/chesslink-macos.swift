// Native byte transport only. ChessLink decoding and game ownership live in TypeScript.
import Foundation
import CoreBluetooth
import IOKit
import IOKit.serial
import Darwin

func report(_ value: [String: Any]) {
    guard let data = try? JSONSerialization.data(withJSONObject: value),
          let line = String(data: data, encoding: .utf8) else { return }
    print(line); fflush(stdout)
}

final class Transport: NSObject, CBCentralManagerDelegate, CBPeripheralDelegate {
    var fd: Int32 = -1
    var reader: DispatchSourceRead?
    var central: CBCentralManager?
    var peripheral: CBPeripheral?
    var notify: CBCharacteristic?
    var writer: CBCharacteristic?
    var queue: [Data] = []
    var writing = false
    var scanning = false
    var generation = 0
    var diagnosticScan = false
    var scanDevices = Set<UUID>()
    var boardKind = "chesslink"
    var notifyID = CBUUID(string: "49535343-1E4D-4BD9-BA61-23C647249616")
    var writeID = CBUUID(string: "49535343-8841-43F4-A8D4-ECBE34729BB3")

    func configureBoard(_ kind: String) {
        boardKind = kind
        notifyID = CBUUID(string: kind == "chessnut-air" ? "1B7E8262-2877-41C3-B46E-CF057C562023" : "49535343-1E4D-4BD9-BA61-23C647249616")
        writeID = CBUUID(string: kind == "chessnut-air" ? "1B7E8272-2877-41C3-B46E-CF057C562023" : "49535343-8841-43F4-A8D4-ECBE34729BB3")
    }

    func error(_ message: String) {
        report(["type": "error", "message": message])
        if diagnosticScan { diagnosticScan = false; scanning = false; central?.stopScan(); report(["type": "scan", "error": message]) }
    }
    func disconnect(silent: Bool = false) {
        generation += 1; scanning = false; diagnosticScan = false; queue.removeAll(); writing = false
        reader?.cancel(); reader = nil
        // The source cancel handler owns its captured descriptor, including reconnects.
        fd = -1
        central?.stopScan()
        if let p = peripheral { central?.cancelPeripheralConnection(p) }
        peripheral = nil; notify = nil; writer = nil
        if !silent { report(["type": "disconnected"]) }
    }
    func serial(_ path: String) {
        disconnect(silent: true)
        guard path.hasPrefix("/dev/cu.usbserial") || path.hasPrefix("/dev/cu.usbmodem") else {
            error("Select a USB serial device from the list"); return
        }
        let port = Darwin.open(path, O_RDWR | O_NOCTTY | O_NONBLOCK)
        guard port >= 0 else { error("Cannot open USB port: \(String(cString: strerror(errno)))"); return }
        var config = termios()
        guard tcgetattr(port, &config) == 0 else { Darwin.close(port); error("Cannot read USB configuration"); return }
        cfmakeraw(&config)
        cfsetispeed(&config, speed_t(B38400)); cfsetospeed(&config, speed_t(B38400))
        config.c_cflag |= tcflag_t(CLOCAL | CREAD)
        config.c_cflag &= ~tcflag_t(PARENB | CSTOPB | CSIZE | CRTSCTS)
        config.c_cflag |= tcflag_t(CS8)
        guard tcsetattr(port, TCSANOW, &config) == 0 else { Darwin.close(port); error("Cannot configure USB port"); return }
        var modem: Int32 = TIOCM_DTR
        _ = ioctl(port, TIOCMBIC, &modem)
        fd = port
        let source = DispatchSource.makeReadSource(fileDescriptor: port, queue: .main)
        source.setEventHandler { [weak self] in
            guard let self = self, self.fd == port else { return }
            var bytes = [UInt8](repeating: 0, count: 1024)
            let count = Darwin.read(port, &bytes, bytes.count)
            if count > 0 { report(["type": "data", "hex": bytes.prefix(count).map { String(format: "%02x", $0) }.joined()]) }
            else if count == 0 || (errno != EAGAIN && errno != EINTR) { self.error("USB device disconnected"); self.disconnect() }
        }
        source.setCancelHandler { Darwin.close(port) }
        reader = source; source.resume()
        report(["type": "connected", "transport": "usb", "name": path])
    }
    func bluetooth() {
        disconnect(silent: true); scanning = true
        if central == nil { central = CBCentralManager(delegate: self, queue: .main) }
        else { centralManagerDidUpdateState(central!) }
        let token = generation
        DispatchQueue.main.asyncAfter(deadline: .now() + 25) { [weak self] in
            guard let self = self, self.generation == token, self.writer == nil else { return }
            self.error("Bluetooth connection timed out; check power and Bluetooth permission"); self.disconnect()
        }
    }
    func scanOnly() {
        guard fd < 0, peripheral == nil, !scanning else { error("Disconnect before running a diagnostic scan"); return }
        generation += 1; let token = generation
        diagnosticScan = true; scanDevices.removeAll(); scanning = true
        if central == nil { central = CBCentralManager(delegate: self, queue: .main) }
        else { centralManagerDidUpdateState(central!) }
        DispatchQueue.main.asyncAfter(deadline: .now() + 10) { [weak self] in
            guard let self = self, self.generation == token, self.diagnosticScan else { return }
            self.central?.stopScan(); self.scanning = false; self.diagnosticScan = false
            report(["type": "scan", "count": self.scanDevices.count])
        }
    }
    func centralManagerDidUpdateState(_ central: CBCentralManager) {
        if central.state == .poweredOn {
            if scanning { central.scanForPeripherals(withServices: nil) }
        } else if (scanning || peripheral != nil) && central.state != .unknown && central.state != .resetting {
            error("Bluetooth is unavailable or permission was denied"); disconnect()
        }
    }
    func centralManager(_ central: CBCentralManager, didDiscover p: CBPeripheral, advertisementData: [String: Any], rssi RSSI: NSNumber) {
        guard scanning, peripheral == nil else { return }
        let name = (advertisementData[CBAdvertisementDataLocalNameKey] as? String) ?? p.name ?? ""
        let upper = name.uppercased()
        let compact = upper.replacingOccurrences(of: " ", with: "").replacingOccurrences(of: "-", with: "")
        guard boardKind == "chessnut-air" ? compact.hasPrefix("CHESSNUTAIR") : upper.contains("MILLENNIUM CHESS") else { return }
        if diagnosticScan { scanDevices.insert(p.identifier); return }
        peripheral = p; p.delegate = self; central.stopScan(); central.connect(p)
    }
    func centralManager(_ central: CBCentralManager, didConnect p: CBPeripheral) {
        guard p === peripheral else { central.cancelPeripheralConnection(p); return }
        p.discoverServices(nil)
    }
    func centralManager(_ central: CBCentralManager, didFailToConnect p: CBPeripheral, error: Error?) {
        guard p === peripheral else { return }; self.error(error?.localizedDescription ?? "Bluetooth connection failed"); disconnect()
    }
    func centralManager(_ central: CBCentralManager, didDisconnectPeripheral p: CBPeripheral, error: Error?) {
        guard p === peripheral else { return }; self.error("Bluetooth connection lost"); disconnect()
    }
    func peripheral(_ p: CBPeripheral, didDiscoverServices error: Error?) {
        guard p === peripheral else { return }
        if let error = error { self.error(error.localizedDescription); disconnect(); return }
        for service in p.services ?? [] { p.discoverCharacteristics([notifyID, writeID], for: service) }
    }
    func peripheral(_ p: CBPeripheral, didDiscoverCharacteristicsFor service: CBService, error: Error?) {
        guard p === peripheral else { return }
        if let error = error { self.error(error.localizedDescription); disconnect(); return }
        for c in service.characteristics ?? [] {
            if c.uuid == writeID { writer = c }
            if c.uuid == notifyID { notify = c }
        }
        if let c = notify, writer != nil, !c.isNotifying { p.setNotifyValue(true, for: c) }
    }
    func peripheral(_ p: CBPeripheral, didUpdateNotificationStateFor c: CBCharacteristic, error: Error?) {
        guard p === peripheral, c.uuid == notifyID else { return }
        if let error = error { self.error(error.localizedDescription); disconnect(); return }
        if c.isNotifying { scanning = false; report(["type": "connected", "transport": "bluetooth", "name": p.name ?? (boardKind == "chessnut-air" ? "Chessnut Air" : "ChessLink")]) }
    }
    func peripheral(_ p: CBPeripheral, didUpdateValueFor c: CBCharacteristic, error: Error?) {
        guard p === peripheral, c.uuid == notifyID else { return }
        if let error = error { self.error(error.localizedDescription); return }
        if let bytes = c.value { report(["type": "data", "hex": bytes.map { String(format: "%02x", $0) }.joined()]) }
    }
    func send(_ data: Data) {
        guard data.count <= 512 else { error("Invalid transport payload"); return }
        queue.append(data); pump()
    }
    func pump() {
        guard !writing, !queue.isEmpty else { return }
        if fd >= 0 {
            let data = queue.removeFirst()
            let written = data.withUnsafeBytes { Darwin.write(fd, $0.baseAddress, data.count) }
            if written != data.count { error("USB write failed"); disconnect(); return }
            pump(); return
        }
        guard let p = peripheral, let c = writer, notify?.isNotifying == true else { queue.removeAll(); return }
        guard c.properties.contains(.write) || c.properties.contains(.writeWithoutResponse) else { error("Board characteristic is not writable"); disconnect(); return }
        let writeType: CBCharacteristicWriteType = boardKind == "chessnut-air" && c.properties.contains(.writeWithoutResponse) ? .withoutResponse : (c.properties.contains(.write) ? .withResponse : .withoutResponse)
        if writeType == .withoutResponse && !p.canSendWriteWithoutResponse { return }
        writing = true
        let capacity = max(1, min(20, p.maximumWriteValueLength(for: writeType)))
        let chunk = queue[0].prefix(capacity)
        queue[0].removeFirst(chunk.count)
        if queue[0].isEmpty { queue.removeFirst() }
        p.writeValue(Data(chunk), for: c, type: writeType)
        if writeType == .withoutResponse { scheduleNextWrite() }
    }
    func peripheralIsReady(toSendWriteWithoutResponse p: CBPeripheral) { if p === peripheral { pump() } }
    func scheduleNextWrite() {
        let token = generation
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.1) { [weak self] in
            guard let self = self, self.generation == token else { return }; self.writing = false; self.pump()
        }
    }
    func peripheral(_ p: CBPeripheral, didWriteValueFor c: CBCharacteristic, error: Error?) {
        guard p === peripheral else { return }
        if let error = error { self.error(error.localizedDescription); disconnect(); return }
        scheduleNextWrite()
    }
    func command(_ message: [String: Any]) {
        switch message["op"] as? String {
        case "ports":
            var ports = ((try? FileManager.default.contentsOfDirectory(atPath: "/dev")) ?? [])
                .filter { $0.hasPrefix("cu.usbserial") || $0.hasPrefix("cu.usbmodem") }.sorted().map { "/dev/" + $0 }
            var iterator: io_iterator_t = 0
            var preferred = Set<String>()
            if IOServiceGetMatchingServices(kIOMainPortDefault, IOServiceMatching(kIOSerialBSDServiceValue), &iterator) == KERN_SUCCESS {
                while true {
                    let service = IOIteratorNext(iterator)
                    if service == 0 { break }
                    defer { IOObjectRelease(service) }
                    let options = IOOptionBits(kIORegistryIterateRecursively | kIORegistryIterateParents)
                    let vid = IORegistryEntrySearchCFProperty(service, kIOServicePlane, "idVendor" as CFString, kCFAllocatorDefault, options) as? NSNumber
                    let pid = IORegistryEntrySearchCFProperty(service, kIOServicePlane, "idProduct" as CFString, kCFAllocatorDefault, options) as? NSNumber
                    if vid?.intValue == 0x0403 && pid?.intValue == 0x6001,
                       let port = IORegistryEntryCreateCFProperty(service, kIOCalloutDeviceKey as CFString, kCFAllocatorDefault, 0)?.takeRetainedValue() as? String { preferred.insert(port) }
                }
                IOObjectRelease(iterator)
            }
            ports.sort { a, b in preferred.contains(a) == preferred.contains(b) ? a < b : preferred.contains(a) }
            report(["type": "ports", "ports": ports, "ftdiCandidates": preferred.count])
        case "scan":
            let kind = message["board"] as? String ?? "chesslink"
            guard kind == "chesslink" || kind == "chessnut-air" else { error("Unsupported board"); return }
            configureBoard(kind); scanOnly()
        case "connect":
            let kind = message["board"] as? String ?? "chesslink"
            guard kind == "chesslink" || kind == "chessnut-air" else { error("Unsupported board"); return }
            configureBoard(kind)
            if message["transport"] as? String == "usb" { serial(message["port"] as? String ?? "") }
            else { bluetooth() }
        case "write":
            guard let text = message["hex"] as? String, text.count % 2 == 0 else { return }
            var data = Data(); var i = text.startIndex
            while i < text.endIndex { let end = text.index(i, offsetBy: 2); guard let b = UInt8(text[i..<end], radix: 16) else { return }; data.append(b); i = end }
            send(data)
        case "disconnect": disconnect()
        case "quit": finish(Date().addingTimeInterval(2))
        default: error("Unknown transport command")
        }
    }
    func finish(_ deadline: Date) {
        if (queue.isEmpty && !writing) || Date() >= deadline { disconnect(); exit(0) }
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.05) { self.finish(deadline) }
    }
}

let transport = Transport()
DispatchQueue.global().async {
    while let line = readLine() {
        if let data = line.data(using: .utf8), let value = try? JSONSerialization.jsonObject(with: data) as? [String: Any] {
            DispatchQueue.main.async { transport.command(value) }
        }
    }
    DispatchQueue.main.async { transport.finish(Date().addingTimeInterval(2)) }
}
RunLoop.main.run()
