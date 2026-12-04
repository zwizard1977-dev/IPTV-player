package com.wizardiptv.firetv

import android.content.Context
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import android.os.Build
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.io.InputStream
import java.io.OutputStream
import java.net.Inet4Address
import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.NetworkInterface
import java.net.ServerSocket
import java.net.Socket
import java.net.SocketTimeoutException
import java.net.URLDecoder
import java.nio.ByteBuffer
import java.nio.charset.CharacterCodingException
import java.nio.charset.CodingErrorAction
import java.nio.charset.StandardCharsets
import java.security.MessageDigest
import java.security.SecureRandom
import java.util.Locale
import java.util.concurrent.Executors
import java.util.concurrent.Semaphore
import java.util.concurrent.atomic.AtomicBoolean

/**
 * Lokalni Wi-Fi / LAN web poslužitelj za unos M3U, Xtream i Stalker listi s mobitela
 * izravno na Android TV / Fire TV uređaj (prema StreamVault QR pairing obrascu).
 */
class LanPairingServer(
    private val context: Context,
    private val onPlaylistSubmitted: (JSONObject) -> Unit,
) {
    companion object {
        private const val PAIRING_TTL_MS = 10 * 60 * 1000L
        private const val SOCKET_READ_TIMEOUT_MS = 5000
        private const val MAX_CONCURRENT_CLIENTS = 4
        private const val MAX_HEADER_BYTES = 16 * 1024
        private const val MAX_HEADER_COUNT = 64
        private const val MAX_LINE_BYTES = 4 * 1024
        private const val MAX_BODY_BYTES = 512 * 1024
    }

    private val secureRandom = SecureRandom()
    private val executor = Executors.newCachedThreadPool()
    private val stateLock = Any()

    private var serverSocket: ServerSocket? = null
    private var acceptThread: Thread? = null
    private var activeToken: String = ""
    private var activeUrl: String = ""
    private var activeHost: String = ""
    private var activePort: Int = 0
    private var expiresAtMs: Long = 0L
    private val running = AtomicBoolean(false)
    private val clientSlots = Semaphore(MAX_CONCURRENT_CLIENTS)

    private class HttpParseException(val statusCode: Int) : Exception()

    private data class ParsedRequest(
        val method: String,
        val pathAndQuery: String,
        val headers: Map<String, String>,
        val body: String,
    )

    fun start(): JSONObject {
        synchronized(stateLock) {
            stopLocked()
            val lanIp = resolveLanIpv4Address()
            if (lanIp.isNullOrBlank()) {
                return JSONObject().apply {
                    put("ok", false)
                    put("error", "Uređaj nije spojen na lokalnu Wi-Fi ili Ethernet mrežu.")
                }
            }
            return try {
                val socket = ServerSocket().apply {
                    bind(InetSocketAddress(InetAddress.getByName(lanIp), 0), 8)
                }
                val token = generateToken()
                val port = socket.localPort
                val url = "http://$lanIp:$port/pair?t=$token"
                val expiry = System.currentTimeMillis() + PAIRING_TTL_MS

                serverSocket = socket
                activeToken = token
                activeHost = lanIp
                activePort = port
                activeUrl = url
                expiresAtMs = expiry
                running.set(true)

                val thread = Thread { acceptLoop(socket, token, expiry) }.apply {
                    isDaemon = true
                    name = "WizardLanPairingAccept"
                }
                acceptThread = thread
                thread.start()

                JSONObject().apply {
                    put("ok", true)
                    put("url", url)
                    put("host", lanIp)
                    put("port", port)
                    put("expiresAt", expiry)
                }
            } catch (err: Exception) {
                stopLocked()
                JSONObject().apply {
                    put("ok", false)
                    put("error", err.message ?: "Pokretanje lokalnog web poslužitelja nije uspjelo.")
                }
            }
        }
    }

    fun stop() {
        synchronized(stateLock) {
            stopLocked()
        }
    }

    fun getStatusJson(): JSONObject {
        synchronized(stateLock) {
            val active = running.get() &&
                serverSocket != null &&
                serverSocket?.isClosed == false &&
                System.currentTimeMillis() < expiresAtMs
            return JSONObject().apply {
                put("ok", active)
                put("url", if (active) activeUrl else "")
                put("host", if (active) activeHost else "")
                put("port", if (active) activePort else 0)
                put("expiresAt", if (active) expiresAtMs else 0L)
            }
        }
    }

    private fun stopLocked() {
        running.set(false)
        activeToken = ""
        activeUrl = ""
        activeHost = ""
        activePort = 0
        expiresAtMs = 0L
        runCatching { serverSocket?.close() }
        serverSocket = null
        acceptThread?.interrupt()
        acceptThread = null
    }

    private fun acceptLoop(socket: ServerSocket, sessionToken: String, sessionExpiry: Long) {
        while (running.get() && !socket.isClosed && System.currentTimeMillis() < sessionExpiry) {
            val client = runCatching { socket.accept() }.getOrNull() ?: break
            if (!clientSlots.tryAcquire()) {
                runCatching {
                    client.soTimeout = SOCKET_READ_TIMEOUT_MS
                    writeResponse(client.getOutputStream(), 503, "text/plain; charset=utf-8", "Poslužitelj je zauzet.")
                }
                runCatching { client.close() }
                continue
            }
            executor.execute {
                try {
                    handleClient(client, socket, sessionToken, sessionExpiry)
                } catch (_: Exception) {
                    // ignore individual connection failures
                } finally {
                    runCatching { client.close() }
                    clientSlots.release()
                }
            }
        }
    }

    private fun handleClient(
        client: Socket,
        socket: ServerSocket,
        sessionToken: String,
        sessionExpiry: Long,
    ) {
        client.soTimeout = SOCKET_READ_TIMEOUT_MS
        val req = try {
            readHttpRequest(client.getInputStream())
        } catch (err: HttpParseException) {
            writeResponse(client.getOutputStream(), err.statusCode, "text/plain; charset=utf-8", "")
            return
        } catch (_: SocketTimeoutException) {
            writeResponse(client.getOutputStream(), 408, "text/plain; charset=utf-8", "")
            return
        }

        val stillValid = synchronized(stateLock) {
            running.get() && serverSocket === socket && System.currentTimeMillis() < sessionExpiry
        }
        if (!stillValid) {
            writeHtml(
                client.getOutputStream(),
                403,
                renderResultPage(
                    success = false,
                    title = "Sesija je istekla",
                    details = "Osvježite QR kod u Wizard IPTV aplikaciji na TV-u i skenirajte ga ponovno.",
                ),
            )
            return
        }

        val path = req.pathAndQuery.substringBefore('?')
        when {
            req.method == "GET" && (path == "/pair" || path == "/") -> {
                val query = parseForm(req.pathAndQuery.substringAfter('?', ""))
                val token = query?.get("t")
                if (!constantTimeEquals(sessionToken, token)) {
                    writeHtml(
                        client.getOutputStream(),
                        403,
                        renderResultPage(
                            success = false,
                            title = "Nevažeći pristupni kod",
                            details = "Skenirajte aktivni QR kod prikazan na televizoru.",
                        ),
                    )
                    return
                }
                writeHtml(client.getOutputStream(), 200, renderFormPage(sessionToken))
            }

            req.method == "POST" && path == "/submit" -> {
                val contentType = req.headers["content-type"]
                    ?.substringBefore(';')
                    ?.trim()
                    ?.lowercase(Locale.US)
                if (contentType != "application/x-www-form-urlencoded") {
                    writeResponse(client.getOutputStream(), 415, "text/plain; charset=utf-8", "")
                    return
                }
                val form = parseForm(req.body)
                if (form == null) {
                    writeHtml(
                        client.getOutputStream(),
                        400,
                        renderResultPage(
                            success = false,
                            title = "Neispravan format zahtjeva",
                            details = "Provjerite unesene podatke i pokušajte ponovno.",
                        ),
                    )
                    return
                }
                if (!constantTimeEquals(sessionToken, form["token"])) {
                    writeHtml(
                        client.getOutputStream(),
                        403,
                        renderResultPage(
                            success = false,
                            title = "Sesija nije važeća",
                            details = "Osvježite QR kod na TV-u i pokušajte ponovno.",
                        ),
                    )
                    return
                }

                val validation = validateAndBuildPayload(form)
                if (validation.first != null) {
                    writeHtml(
                        client.getOutputStream(),
                        400,
                        renderResultPage(
                            success = false,
                            title = "Provjerite podatke",
                            details = validation.first ?: "Uneseni podaci nisu potpuni.",
                            retryHref = "/pair?t=${escapeHtml(sessionToken)}",
                        ),
                    )
                    return
                }

                val payload = validation.second!!
                onPlaylistSubmitted(payload)
                val submittedName = payload.optString("name", "IPTV lista")
                writeHtml(
                    client.getOutputStream(),
                    200,
                    renderResultPage(
                        success = true,
                        title = "Poslano u Wizard IPTV!",
                        details = "Izvor \"$submittedName\" poslan je izravno na vaš TV Box i učitava se u aplikaciji.",
                        retryHref = "/pair?t=${escapeHtml(sessionToken)}",
                        retryLabel = "Pošalji još jednu listu",
                    ),
                )
            }

            else -> {
                writeResponse(client.getOutputStream(), 404, "text/plain; charset=utf-8", "Not Found")
            }
        }
    }

    private fun validateAndBuildPayload(form: Map<String, String>): Pair<String?, JSONObject?> {
        val rawType = form["type"].orEmpty().trim().lowercase(Locale.US)
        val sourceType = when (rawType) {
            "m3u", "m3u_url" -> "m3u_url"
            "m3u_file" -> "m3u_file"
            "xtream" -> "xtream"
            "stalker" -> "stalker"
            else -> return "Odaberite vrstu izvora (M3U, Xtream ili Stalker)." to null
        }

        val name = form["name"].orEmpty().trim().take(120)
        val lockWithPin = form["lockWithPin"] == "1" || form["lockWithPin"] == "on" || form["lockWithPin"] == "true"
        val json = JSONObject().apply {
            put("id", "lan_${System.currentTimeMillis()}")
            put("sourceType", sourceType)
            put("lockWithPin", lockWithPin)
        }

        when (sourceType) {
            "m3u_url" -> {
                val url = form["m3uUrl"].orEmpty().trim().take(1500)
                val epgUrl = form["epgUrl"].orEmpty().trim().take(1500)
                if (!isHttpUrl(url)) {
                    return "Unesite ispravan M3U URL (http:// ili https://)." to null
                }
                if (epgUrl.isNotEmpty() && !isHttpUrl(epgUrl)) {
                    return "EPG XMLTV URL mora započinjati s http:// ili https://." to null
                }
                json.put("name", name.ifEmpty { "M3U Lista (Wi-Fi)" })
                json.put("url", url)
                if (epgUrl.isNotEmpty()) json.put("epgUrl", epgUrl)
            }

            "m3u_file" -> {
                val rawM3u = form["rawM3uContent"].orEmpty().trim().take(400000)
                if (rawM3u.isEmpty() || (!rawM3u.contains("#EXTM3U") && !rawM3u.contains("http"))) {
                    return "Zalijepite važeći M3U sadržaj s #EXTM3U ili stream linkovima." to null
                }
                json.put("name", name.ifEmpty { "M3U Lista (Wi-Fi)" })
                json.put("rawM3uContent", rawM3u)
            }

            "xtream" -> {
                val serverUrl = form["serverUrl"].orEmpty().trim().take(1500)
                val username = form["username"].orEmpty().trim().take(120)
                val password = form["password"].orEmpty().trim().take(120)
                if (!isHttpUrl(serverUrl) || username.isEmpty() || password.isEmpty()) {
                    return "Xtream poslužitelj, korisničko ime i lozinka su obavezni." to null
                }
                json.put("name", name.ifEmpty { "Xtream Codes (Wi-Fi)" })
                json.put("url", serverUrl)
                json.put("username", username)
                json.put("password", password)
            }

            "stalker" -> {
                val serverUrl = form["serverUrl"].orEmpty().trim().take(1500)
                val mac = normalizeMacAddress(form["macAddress"].orEmpty())
                if (!isHttpUrl(serverUrl) || mac.isEmpty()) {
                    return "Unesite ispravan Stalker URL i MAC adresu (npr. 00:1A:79:XX:XX:XX)." to null
                }
                json.put("name", name.ifEmpty { "Stalker Portal (Wi-Fi)" })
                json.put("url", serverUrl)
                json.put("macAddress", mac)
            }
        }
        return null to json
    }

    private fun isHttpUrl(raw: String): Boolean {
        val lower = raw.trim().lowercase(Locale.US)
        return (lower.startsWith("http://") || lower.startsWith("https://")) && lower.length > 10
    }

    private fun normalizeMacAddress(raw: String): String {
        val clean = raw.uppercase(Locale.US).replace(Regex("[^0-9A-Z]"), "")
        if (clean.length != 12) return ""
        return clean.chunked(2).joinToString(":")
    }

    private fun readHttpRequest(input: InputStream): ParsedRequest {
        var headerBudget = 0
        fun consumeBudget(delta: Int = 1) {
            headerBudget += delta
            if (headerBudget > MAX_HEADER_BYTES) throw HttpParseException(431)
        }

        fun readLine(maxBytes: Int): String? {
            val out = ByteArrayOutputStream()
            while (true) {
                val b = input.read()
                if (b < 0) {
                    if (out.size() == 0) return null
                    throw HttpParseException(400)
                }
                consumeBudget()
                if (b == '\n'.code) break
                if (out.size() >= maxBytes) throw HttpParseException(431)
                out.write(b)
            }
            val arr = out.toByteArray()
            val end = if (arr.lastOrNull() == '\r'.code.toByte()) arr.size - 1 else arr.size
            return String(arr, 0, end, StandardCharsets.ISO_8859_1)
        }

        val requestLine = readLine(MAX_LINE_BYTES) ?: throw HttpParseException(400)
        val parts = requestLine.trim().split(Regex("\\s+"), limit = 3)
        if (parts.size != 3 || !parts[2].startsWith("HTTP/1.")) {
            throw HttpParseException(400)
        }

        val headers = LinkedHashMap<String, String>()
        var count = 0
        while (true) {
            val line = readLine(MAX_LINE_BYTES) ?: throw HttpParseException(400)
            if (line.isEmpty()) break
            if (++count > MAX_HEADER_COUNT) throw HttpParseException(431)
            val idx = line.indexOf(':')
            if (idx <= 0) throw HttpParseException(400)
            val key = line.substring(0, idx).trim().lowercase(Locale.US)
            val value = line.substring(idx + 1).trim()
            if (key.isEmpty()) throw HttpParseException(400)
            headers[key] = value
        }

        val method = parts[0].uppercase(Locale.US)
        val body = if (method == "POST") {
            val lenStr = headers["content-length"] ?: throw HttpParseException(411)
            if (lenStr.isEmpty() || lenStr.any { it !in '0'..'9' }) throw HttpParseException(400)
            val len = lenStr.toLongOrNull() ?: throw HttpParseException(400)
            if (len > MAX_BODY_BYTES) throw HttpParseException(413)
            val bytes = ByteArray(len.toInt())
            var offset = 0
            while (offset < bytes.size) {
                val n = input.read(bytes, offset, bytes.size - offset)
                if (n < 0) throw HttpParseException(400)
                offset += n
            }
            try {
                StandardCharsets.UTF_8.newDecoder()
                    .onMalformedInput(CodingErrorAction.REPORT)
                    .onUnmappableCharacter(CodingErrorAction.REPORT)
                    .decode(ByteBuffer.wrap(bytes))
                    .toString()
            } catch (_: CharacterCodingException) {
                throw HttpParseException(400)
            }
        } else {
            ""
        }

        return ParsedRequest(method, parts[1], headers, body)
    }

    private fun parseForm(raw: String): Map<String, String>? {
        if (raw.isBlank()) return emptyMap()
        val result = LinkedHashMap<String, String>()
        for (part in raw.split('&')) {
            if (part.isBlank()) continue
            val eq = part.indexOf('=')
            val key = decodeUrlPart(if (eq >= 0) part.substring(0, eq) else part) ?: return null
            val value = decodeUrlPart(if (eq >= 0) part.substring(eq + 1) else "") ?: return null
            if (key.isBlank()) return null
            result[key] = value
        }
        return result
    }

    private fun decodeUrlPart(value: String): String? = try {
        URLDecoder.decode(value, "UTF-8")
    } catch (_: Exception) {
        null
    }

    private fun constantTimeEquals(expected: String, provided: String?): Boolean {
        if (provided == null) return false
        return MessageDigest.isEqual(
            expected.toByteArray(StandardCharsets.UTF_8),
            provided.toByteArray(StandardCharsets.UTF_8),
        )
    }

    private fun generateToken(): String {
        val bytes = ByteArray(16)
        secureRandom.nextBytes(bytes)
        return bytes.joinToString("") { "%02x".format(it) }
    }

    private fun resolveLanIpv4Address(): String? {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            val cm = context.getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager
            val network = cm?.activeNetwork
            val caps = network?.let(cm::getNetworkCapabilities)
            val isLan = caps != null && (
                caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) ||
                    caps.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET)
                )
            if (isLan) {
                val addr = cm?.getLinkProperties(network)
                    ?.linkAddresses
                    ?.asSequence()
                    ?.mapNotNull { it.address as? Inet4Address }
                    ?.firstOrNull(::isUsableLanAddress)
                    ?.hostAddress
                if (!addr.isNullOrBlank()) return addr
            }
        }
        return runCatching {
            NetworkInterface.getNetworkInterfaces()
                ?.toList()
                .orEmpty()
                .asSequence()
                .filter { iface ->
                    iface.name.startsWith("wlan", ignoreCase = true) ||
                        iface.name.startsWith("eth", ignoreCase = true) ||
                        iface.name.startsWith("en", ignoreCase = true) ||
                        iface.name.startsWith("p2p", ignoreCase = true)
                }
                .filter { runCatching { it.isUp && !it.isLoopback }.getOrDefault(false) }
                .flatMap { iface ->
                    val priority = when {
                        iface.name.startsWith("wlan", ignoreCase = true) -> 0
                        iface.name.startsWith("eth", ignoreCase = true) -> 1
                        iface.name.startsWith("en", ignoreCase = true) -> 2
                        else -> 3
                    }
                    iface.inetAddresses.toList().asSequence()
                        .filterIsInstance<Inet4Address>()
                        .filter(::isUsableLanAddress)
                        .map { priority to it }
                }
                .sortedBy { it.first }
                .firstOrNull()
                ?.second
                ?.hostAddress
        }.getOrNull()
    }

    private fun isUsableLanAddress(addr: Inet4Address): Boolean =
        !addr.isLoopbackAddress && !addr.isLinkLocalAddress && !addr.isAnyLocalAddress

    private fun writeHtml(output: OutputStream, status: Int, html: String) {
        writeResponse(output, status, "text/html; charset=utf-8", html)
    }

    private fun writeResponse(output: OutputStream, status: Int, contentType: String, body: String) {
        val statusText = when (status) {
            200 -> "OK"
            400 -> "Bad Request"
            403 -> "Forbidden"
            404 -> "Not Found"
            408 -> "Request Timeout"
            411 -> "Length Required"
            413 -> "Content Too Large"
            415 -> "Unsupported Media Type"
            431 -> "Request Header Fields Too Large"
            503 -> "Service Unavailable"
            else -> "Error"
        }
        val bytes = body.toByteArray(StandardCharsets.UTF_8)
        val headers = (
            "HTTP/1.1 $status $statusText\r\n" +
                "Content-Type: $contentType\r\n" +
                "Content-Length: ${bytes.size}\r\n" +
                "Cache-Control: no-store\r\n" +
                "X-Content-Type-Options: nosniff\r\n" +
                "Referrer-Policy: no-referrer\r\n" +
                "Content-Security-Policy: default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'\r\n" +
                "Connection: close\r\n\r\n"
            ).toByteArray(StandardCharsets.UTF_8)
        runCatching {
            output.write(headers)
            output.write(bytes)
            output.flush()
        }
    }

    private fun escapeHtml(raw: String): String =
        raw.replace("&", "&amp;")
            .replace("<", "&lt;")
            .replace(">", "&gt;")
            .replace("\"", "&quot;")
            .replace("'", "&#39;")

    private fun companionStyles(): String = """
        *{box-sizing:border-box}
        :root{color-scheme:dark;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;color:#eff2f8;background:#070B12}
        body{margin:0;min-height:100vh;min-height:100svh;padding:32px 18px;background:radial-gradient(ellipse at 50% 0,rgba(37,99,235,.18),transparent 65%);-webkit-font-smoothing:antialiased}
        main{max-width:580px;margin:0 auto}
        .brand{display:flex;align-items:center;gap:11px;font-size:20px;font-weight:750;letter-spacing:-.4px;margin-bottom:28px}
        .brand-mark{display:grid;place-items:center;width:40px;height:40px;border-radius:12px;color:#dbeafe;background:linear-gradient(140deg,#3b82f6,#1d4ed8);box-shadow:0 4px 20px rgba(37,99,235,.32)}
        .brand-mark svg{width:26px;height:26px}
        header{margin-bottom:22px}
        .eyebrow{display:inline-flex;align-items:center;gap:7px;font-size:11px;font-weight:700;letter-spacing:1.2px;text-transform:uppercase;color:#93c5fd;margin-bottom:10px}
        .status-dot{height:7px;width:7px;border-radius:50%;background:#3b82f6;box-shadow:0 0 10px rgba(59,130,246,.8)}
        h1{font-size:clamp(24px,5vw,32px);line-height:1.2;letter-spacing:-.7px;margin:0 0 8px;font-weight:750;overflow-wrap:anywhere}
        p{font-size:14px;line-height:1.6;color:#94a3b8;margin:0}
        .form-card{background:linear-gradient(145deg,#131926,#0e131e);border:1px solid #243044;border-radius:20px;box-shadow:0 24px 70px rgba(0,0,0,.45);overflow:hidden}
        .source-section{padding:20px 24px;background:rgba(255,255,255,.02);border-bottom:1px solid #243044}
        .details-section{padding:8px 24px 6px}
        label{display:block;margin:16px 0 7px;font-size:12px;font-weight:600;color:#cbd5e1;letter-spacing:.2px}
        .source-section label{margin-top:0}
        input,select,textarea{display:block;width:100%;min-width:0;min-height:48px;padding:12px 14px;border-radius:10px;border:1px solid #2d3a4f;background:#0a0e17;color:#f1f5f9;font:inherit;font-size:15px;transition:border-color .15s,box-shadow .15s}
        textarea{min-height:120px;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:13px}
        select{cursor:pointer}
        input:focus-visible,select:focus-visible,textarea:focus-visible{outline:0;border-color:#3b82f6;box-shadow:0 0 0 3px rgba(59,130,246,.2)}
        .credentials-row{display:grid;grid-template-columns:1fr 1fr;gap:14px}
        .field-group{display:none}.field-group.active{display:block}
        .field-group .hint{font-size:12px;margin-top:8px;color:#94a3b8}
        .check{display:flex;align-items:center;gap:10px;margin:18px 0 10px;font-size:13px;color:#cbd5e1;cursor:pointer}
        .check input{width:18px;height:18px;min-height:18px;margin:0}
        .submit-section{padding:20px 24px 24px}
        button,a.btn{display:flex;align-items:center;justify-content:center;gap:12px;width:100%;min-height:50px;padding:13px 20px;border:1px solid #60a5fa;border-radius:11px;background:linear-gradient(110deg,#3b82f6,#2563eb);color:#ffffff;font:inherit;font-weight:700;font-size:15px;cursor:pointer;text-decoration:none;box-shadow:0 6px 24px rgba(37,99,235,.28)}
        button:hover,a.btn:hover{filter:brightness(1.08)}
        .warning{display:flex;align-items:flex-start;gap:11px;border:1px solid rgba(245,158,11,.25);border-radius:12px;background:rgba(245,158,11,.06);padding:13px 15px;margin-top:18px}
        .warning p{font-size:12px;line-height:1.55;color:#fcd34d}
        .warning-icon{display:grid;place-items:center;flex-shrink:0;width:18px;height:18px;border:1px solid #fbbf24;border-radius:50%;font-size:11px;font-weight:700;color:#fbbf24;margin-top:2px}
        footer{padding:18px 14px 0;color:#64748b;font-size:12px;line-height:1.6;text-align:center}
        .result{text-align:center;padding:42px 24px}
        .result p{max-width:440px;margin:0 auto 18px;color:#cbd5e1}
        .result-icon{display:grid;place-items:center;width:62px;height:62px;margin:0 auto 20px;border-radius:50%;font-size:28px;font-weight:700}
        .success{color:#6ee7b7;background:rgba(16,185,129,.12);border:1px solid rgba(16,185,129,.45)}
        .failure{color:#fca5a5;background:rgba(239,68,68,.12);border:1px solid rgba(239,68,68,.45)}
        @media(max-width:480px){.credentials-row{grid-template-columns:1fr;gap:0}}
    """.trimIndent()

    private fun brandHeader(): String = """
        <div class="brand">
          <span class="brand-mark" aria-hidden="true">
            <svg viewBox="0 0 32 32" fill="none"><path d="M7 9h18v11H7z" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/><path d="m14 11.8 6 3.2-6 3.2v-6.4Z" fill="currentColor"/><path d="M12 24h8" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>
          </span>
          <span>Wizard IPTV</span>
        </div>
    """.trimIndent()

    private fun renderFormPage(token: String): String = """
        <!doctype html>
        <html lang="hr">
        <head>
          <meta charset="utf-8">
          <meta name="viewport" content="width=device-width, initial-scale=1">
          <meta name="color-scheme" content="dark">
          <meta name="theme-color" content="#070B12">
          <title>Wizard IPTV — Unos liste s mobitela</title>
          <style>${companionStyles()}</style>
        </head>
        <body>
        <main>
          ${brandHeader()}
          <header>
            <span class="eyebrow"><span class="status-dot" aria-hidden="true"></span>Izravna Wi-Fi veza s TV-om</span>
            <h1>Pošaljite IPTV listu na televizor</h1>
            <p>Odaberite vrstu izvora i upišite podatke s mobitela ili računala. Lista će se odmah pojaviti u Wizard IPTV aplikaciji.</p>
          </header>
          <div class="form-card">
            <form method="post" action="/submit" accept-charset="utf-8">
              <input type="hidden" name="token" value="${escapeHtml(token)}">
              <div class="source-section">
                <label for="type">Vrsta izvora</label>
                <select name="type" id="type" onchange="updateType()">
                  <option value="xtream">Xtream Codes (Poslužitelj + Prijava)</option>
                  <option value="m3u">M3U / M3U8 URL adresa</option>
                  <option value="m3u_file">M3U tekst (zalijepi listu)</option>
                  <option value="stalker">Stalker / Ministra Portal (MAC)</option>
                </select>
              </div>
              <div class="details-section">
                <label for="name">Naziv liste / portala (opcionalno)</label>
                <input id="name" name="name" autocomplete="off" placeholder="Npr. Glavna Lista">

                <div id="serverFields" class="field-group active">
                  <label for="serverUrl">Poslužitelj / Portal URL</label>
                  <input id="serverUrl" name="serverUrl" inputmode="url" autocomplete="url" autocapitalize="none" spellcheck="false" dir="ltr" placeholder="http://portal.hr:8080">
                  <div id="xtreamCreds" class="credentials-row">
                    <div>
                      <label for="username">Korisničko ime</label>
                      <input id="username" name="username" autocomplete="username" autocapitalize="none" spellcheck="false">
                    </div>
                    <div>
                      <label for="password">Lozinka</label>
                      <input id="password" name="password" type="password" autocomplete="current-password">
                    </div>
                  </div>
                </div>

                <div id="m3uFields" class="field-group">
                  <label for="m3uUrl">M3U / M3U8 URL adresa</label>
                  <input id="m3uUrl" name="m3uUrl" inputmode="url" autocomplete="url" autocapitalize="none" spellcheck="false" dir="ltr" placeholder="https://portal.hr/get.php?username=...&password=...&type=m3u_plus" disabled>
                  <label for="epgUrl">EPG XMLTV URL (opcionalno)</label>
                  <input id="epgUrl" name="epgUrl" inputmode="url" autocomplete="off" autocapitalize="none" spellcheck="false" dir="ltr" placeholder="Automatski xml_plus ako ostavite prazno" disabled>
                </div>

                <div id="m3uFileFields" class="field-group">
                  <label for="rawM3uContent">Zalijepite M3U sadržaj (#EXTM3U)</label>
                  <textarea id="rawM3uContent" name="rawM3uContent" spellcheck="false" dir="ltr" placeholder="#EXTM3U&#10;#EXTINF:-1,HRT 1&#10;https://..." disabled></textarea>
                </div>

                <div id="stalkerFields" class="field-group">
                  <label for="macAddress">Stalker MAC adresa</label>
                  <input id="macAddress" name="macAddress" autocomplete="off" autocapitalize="characters" spellcheck="false" dir="ltr" placeholder="00:1A:79:XX:XX:XX" disabled>
                  <p class="hint">Unesite portal URL iznad (npr. http://portal.hr/stalker_portal/c/) i pripadajuću MAC adresu.</p>
                </div>

                <label class="check">
                  <input type="checkbox" name="lockWithPin" value="1">
                  <span>Zaključaj ovu listu PIN-om nakon uvoza</span>
                </label>
              </div>
              <div class="submit-section">
                <button type="submit"><span>Pošalji u Wizard IPTV</span><span aria-hidden="true">&rarr;</span></button>
              </div>
            </form>
          </div>
          <aside class="warning">
            <span class="warning-icon" aria-hidden="true">!</span>
            <p>Podaci se šalju izravno vašoj lokalnoj kućnoj Wi-Fi mrežom bez pohrane na vanjske poslužitelje.</p>
          </aside>
          <footer>Mobitel i TV Box moraju biti spojeni na istu Wi-Fi mrežu.</footer>
        </main>
        <script>
          function setGroup(id, active){
            var group=document.getElementById(id);
            if(!group)return;
            group.classList.toggle('active', active);
            group.querySelectorAll('input,select,textarea').forEach(function(el){ el.disabled = !active; });
          }
          function updateType(){
            var type=document.getElementById('type').value;
            setGroup('serverFields', type === 'xtream' || type === 'stalker');
            var creds=document.getElementById('xtreamCreds');
            if(creds){
              var isXtream = (type === 'xtream');
              creds.style.display = isXtream ? 'grid' : 'none';
              creds.querySelectorAll('input').forEach(function(el){ el.disabled = !isXtream; });
            }
            setGroup('m3uFields', type === 'm3u');
            setGroup('m3uFileFields', type === 'm3u_file');
            setGroup('stalkerFields', type === 'stalker');
          }
          updateType();
        </script>
        </body>
        </html>
    """.trimIndent()

    private fun renderResultPage(
        success: Boolean,
        title: String,
        details: String,
        retryHref: String? = null,
        retryLabel: String = "Pokušaj ponovno",
    ): String {
        val kind = if (success) "success" else "failure"
        val icon = if (success) "&#10003;" else "!"
        val btn = if (!retryHref.isNullOrBlank()) {
            "<a class=\"btn\" href=\"${escapeHtml(retryHref)}\">${escapeHtml(retryLabel)}</a>"
        } else {
            ""
        }
        return """
            <!doctype html>
            <html lang="hr">
            <head>
              <meta charset="utf-8">
              <meta name="viewport" content="width=device-width, initial-scale=1">
              <meta name="color-scheme" content="dark">
              <meta name="theme-color" content="#070B12">
              <title>${escapeHtml(title)} — Wizard IPTV</title>
              <style>${companionStyles()}</style>
            </head>
            <body>
            <main>
              ${brandHeader()}
              <section class="form-card result">
                <span class="result-icon $kind" aria-hidden="true">$icon</span>
                <h1>${escapeHtml(title)}</h1>
                <p>${escapeHtml(details)}</p>
                $btn
              </section>
            </main>
            </body>
            </html>
        """.trimIndent()
    }
}
