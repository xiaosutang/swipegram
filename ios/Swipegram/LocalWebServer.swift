import Foundation
import Network

final class LocalWebServer {
    private let webRoot: URL
    private let queue = DispatchQueue(label: "com.swipegram.webserver")
    private let onSaveFile: (URL) -> Void
    private var listener: NWListener?

    init(webRoot: URL, onSaveFile: @escaping (URL) -> Void) {
        self.webRoot = webRoot
        self.onSaveFile = onSaveFile
    }

    func start() throws -> UInt16 {
        let params = NWParameters.tcp
        params.allowLocalEndpointReuse = true
        let listener = try NWListener(using: params, on: .any)
        self.listener = listener

        let semaphore = DispatchSemaphore(value: 0)
        var boundPort: UInt16 = 0
        var startError: Error?

        listener.stateUpdateHandler = { state in
            switch state {
            case .ready:
                boundPort = listener.port?.rawValue ?? 0
                semaphore.signal()
            case .failed(let error):
                startError = error
                semaphore.signal()
            default:
                break
            }
        }
        listener.newConnectionHandler = { [weak self] connection in
            self?.accept(connection)
        }
        listener.start(queue: queue)

        _ = semaphore.wait(timeout: .now() + 5)
        if let error = startError {
            throw error
        }
        if boundPort == 0 {
            throw NSError(domain: "Swipegram", code: 1, userInfo: [NSLocalizedDescriptionKey: "Failed to start local server"])
        }
        return boundPort
    }

    private func accept(_ connection: NWConnection) {
        connection.start(queue: queue)
        receive(connection: connection, buffer: Data())
    }

    private func receive(connection: NWConnection, buffer: Data) {
        connection.receive(minimumIncompleteLength: 1, maximumLength: 64 * 1024) { [weak self] data, _, isComplete, error in
            guard let self = self else {
                connection.cancel()
                return
            }
            var buffer = buffer
            if let data = data {
                buffer.append(data)
            }
            if let headerEnd = buffer.range(of: Data("\r\n\r\n".utf8)) {
                let headerData = buffer.subdata(in: 0..<headerEnd.lowerBound)
                let headerText = String(data: headerData, encoding: .utf8) ?? ""
                let lines = headerText.components(separatedBy: "\r\n")
                guard let requestLine = lines.first else {
                    self.sendResponse(connection: connection, status: "400 Bad Request", headers: [:], body: Data())
                    return
                }
                let parts = requestLine.split(separator: " ")
                guard parts.count >= 2 else {
                    self.sendResponse(connection: connection, status: "400 Bad Request", headers: [:], body: Data())
                    return
                }
                let method = String(parts[0])
                let rawPath = String(parts[1])
                let headers = self.parseHeaders(Array(lines.dropFirst()))
                let initialBody = buffer.subdata(in: headerEnd.upperBound..<buffer.count)

                if method == "POST" {
                    self.handlePost(connection: connection, rawPath: rawPath, headers: headers, initialBody: initialBody)
                } else if method == "GET" || method == "HEAD" {
                    self.handleGet(connection: connection, rawPath: rawPath, headers: headers, isHead: method == "HEAD")
                } else {
                    self.sendResponse(connection: connection, status: "405 Method Not Allowed", headers: [:], body: Data())
                }
                return
            }
            if isComplete || error != nil || buffer.count > 1024 * 1024 {
                connection.cancel()
                return
            }
            self.receive(connection: connection, buffer: buffer)
        }
    }

    private func parseHeaders(_ lines: [String]) -> [String: String] {
        var headers: [String: String] = [:]
        for line in lines {
            guard let separator = line.firstIndex(of: ":") else { continue }
            let name = line[..<separator].trimmingCharacters(in: .whitespaces).lowercased()
            let value = line[line.index(after: separator)...].trimmingCharacters(in: .whitespaces)
            headers[name] = value
        }
        return headers
    }

    private func handleGet(connection: NWConnection, rawPath: String, headers: [String: String], isHead: Bool) {
        let pathPart = rawPath.split(separator: "?", maxSplits: 1, omittingEmptySubsequences: false).first.map(String.init) ?? "/"
        var decodedPath = pathPart.removingPercentEncoding ?? pathPart
        if decodedPath.isEmpty || decodedPath == "/" {
            decodedPath = "/index.html"
        }
        if decodedPath.hasPrefix("/") {
            decodedPath.removeFirst()
        }

        let rootURL = webRoot.standardizedFileURL
        var fileURL = rootURL.appendingPathComponent(decodedPath).standardizedFileURL
        if !fileURL.path.hasPrefix(rootURL.path) {
            sendResponse(connection: connection, status: "403 Forbidden", headers: [:], body: Data())
            return
        }

        var isDirectory: ObjCBool = false
        if !FileManager.default.fileExists(atPath: fileURL.path, isDirectory: &isDirectory) || isDirectory.boolValue {
            if fileURL.pathExtension.isEmpty {
                fileURL = rootURL.appendingPathComponent("index.html")
            }
            if !FileManager.default.fileExists(atPath: fileURL.path) {
                sendResponse(connection: connection, status: "404 Not Found", headers: [:], body: Data())
                return
            }
        }

        guard let fileData = try? Data(contentsOf: fileURL) else {
            sendResponse(connection: connection, status: "404 Not Found", headers: [:], body: Data())
            return
        }

        var status = "200 OK"
        var responseBody = fileData
        var extraHeaders = [
            "Content-Type": mimeType(for: fileURL.pathExtension),
            "Accept-Ranges": "bytes",
            "Cache-Control": fileURL.pathExtension.lowercased() == "html" ? "no-store" : "public, max-age=3600",
        ]

        if let rangeHeader = headers["range"], rangeHeader.hasPrefix("bytes=") {
            let rangeSpec = String(rangeHeader.dropFirst("bytes=".count))
            let bounds = rangeSpec.split(separator: "-", maxSplits: 1, omittingEmptySubsequences: false)
            if bounds.count == 2 {
                let total = fileData.count
                let start = Int(bounds[0]) ?? 0
                let end = bounds[1].isEmpty ? total - 1 : min(Int(bounds[1]) ?? total - 1, total - 1)
                if start >= 0, start <= end, end < total {
                    responseBody = fileData.subdata(in: start..<(end + 1))
                    status = "206 Partial Content"
                    extraHeaders["Content-Range"] = "bytes \(start)-\(end)/\(total)"
                }
            }
        }

        sendResponse(connection: connection, status: status, headers: extraHeaders, body: isHead ? Data() : responseBody)
    }

    private func handlePost(connection: NWConnection, rawPath: String, headers: [String: String], initialBody: Data) {
        let queryURL = URLComponents(string: "http://127.0.0.1\(rawPath)")
        let requestedName = queryURL?.queryItems?.first(where: { $0.name == "name" })?.value ?? "video.mp4"
        let safeName = requestedName
            .components(separatedBy: CharacterSet(charactersIn: "/\\:"))
            .joined(separator: "_")
        let fileName = safeName.isEmpty ? "video.mp4" : safeName
        let contentLength = Int(headers["content-length"] ?? "0") ?? 0

        let tempRoot = FileManager.default.temporaryDirectory
            .appendingPathComponent("swipegram-saves", isDirectory: true)
            .appendingPathComponent(UUID().uuidString, isDirectory: true)
        do {
            try FileManager.default.createDirectory(at: tempRoot, withIntermediateDirectories: true)
        } catch {
            sendResponse(connection: connection, status: "500 Internal Server Error", headers: [:], body: Data())
            return
        }

        let fileURL = tempRoot.appendingPathComponent(fileName)
        FileManager.default.createFile(atPath: fileURL.path, contents: nil)
        guard let handle = try? FileHandle(forWritingTo: fileURL) else {
            sendResponse(connection: connection, status: "500 Internal Server Error", headers: [:], body: Data())
            return
        }

        let initialWrite = initialBody.count > contentLength ? initialBody.prefix(contentLength) : initialBody
        if !initialWrite.isEmpty {
            handle.write(Data(initialWrite))
        }
        var received = initialWrite.count

        func finish() {
            try? handle.close()
            let body = Data("{\"ok\":true}".utf8)
            self.sendResponse(connection: connection, status: "200 OK", headers: ["Content-Type": "application/json"], body: body)
            DispatchQueue.main.async { [weak self] in
                self?.onSaveFile(fileURL)
            }
        }

        func receiveMore() {
            if received >= contentLength {
                finish()
                return
            }
            connection.receive(minimumIncompleteLength: 1, maximumLength: 256 * 1024) { [weak self] data, _, isComplete, error in
                guard self != nil else {
                    connection.cancel()
                    return
                }
                if let data = data, !data.isEmpty {
                    let remaining = contentLength - received
                    let chunk = data.count > remaining ? data.prefix(remaining) : data
                    handle.write(Data(chunk))
                    received += chunk.count
                }
                if received >= contentLength || isComplete || error != nil {
                    finish()
                } else {
                    receiveMore()
                }
            }
        }
        receiveMore()
    }

    private func sendResponse(connection: NWConnection, status: String, headers: [String: String], body: Data) {
        var headerLines = [
            "HTTP/1.1 \(status)",
            "Connection: close",
            "Content-Length: \(body.count)",
        ]
        for (key, value) in headers {
            headerLines.append("\(key): \(value)")
        }
        var responseData = Data((headerLines.joined(separator: "\r\n") + "\r\n\r\n").utf8)
        responseData.append(body)
        connection.send(content: responseData, completion: .contentProcessed { _ in
            connection.cancel()
        })
    }

    private func mimeType(for pathExtension: String) -> String {
        switch pathExtension.lowercased() {
        case "html", "htm": return "text/html; charset=utf-8"
        case "js", "mjs": return "text/javascript; charset=utf-8"
        case "css": return "text/css; charset=utf-8"
        case "json": return "application/json; charset=utf-8"
        case "svg": return "image/svg+xml"
        case "png": return "image/png"
        case "jpg", "jpeg": return "image/jpeg"
        case "gif": return "image/gif"
        case "webp": return "image/webp"
        case "avif": return "image/avif"
        case "ico": return "image/x-icon"
        case "mp3": return "audio/mpeg"
        case "mp4": return "video/mp4"
        case "webm": return "video/webm"
        case "ogg", "opus": return "audio/ogg"
        case "wav": return "audio/wav"
        case "wasm": return "application/wasm"
        case "ttf": return "font/ttf"
        case "woff": return "font/woff"
        case "woff2": return "font/woff2"
        case "txt": return "text/plain; charset=utf-8"
        case "map": return "application/json"
        default: return "application/octet-stream"
        }
    }
}
