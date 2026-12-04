package com.wizardiptv.firetv

import android.annotation.SuppressLint
import android.app.UiModeManager
import android.content.Context
import android.content.res.Configuration
import android.graphics.Color
import android.net.Uri
import android.os.Bundle
import android.util.TypedValue
import android.view.KeyEvent
import android.view.View
import android.view.ViewGroup
import android.view.WindowManager
import android.webkit.JavascriptInterface
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.FrameLayout
import android.widget.Toast
import androidx.appcompat.app.AppCompatActivity
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import androidx.webkit.WebViewAssetLoader
import org.json.JSONObject

class MainActivity : AppCompatActivity() {

    private lateinit var rootContainer: FrameLayout
    private lateinit var webView: WebView
    private lateinit var lanPairingServer: LanPairingServer
    private lateinit var nativePlayer: NativeExoPlayerController
    private var customView: View? = null
    private var customViewCallback: WebChromeClient.CustomViewCallback? = null
    private var lastBackPressedMs: Long = 0L

    @Volatile
    private var isTextInputFocused: Boolean = false

    companion object {
        private const val PREFS_NAME = "wizard_tv_prefs"
        private const val KEY_BACKEND_URL = "backend_url"
        private const val DEFAULT_BACKEND_URL = "https://wizardiptv-player.onrender.com"
        private const val ENTRY_URL = "https://appassets.androidplatform.net/index.html"
    }

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)

        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        WindowCompat.setDecorFitsSystemWindows(window, true)
        hideSystemBars()

        lanPairingServer = LanPairingServer(applicationContext) { payload ->
            val quotedJson = JSONObject.quote(payload.toString())
            runOnUiThread {
                if (::webView.isInitialized) {
                    webView.evaluateJavascript(
                        "window.dispatchEvent(new CustomEvent('wizard-lan-import', { detail: JSON.parse($quotedJson) }));",
                        null,
                    )
                }
            }
        }

        nativePlayer = NativeExoPlayerController(this) { stateJson ->
            val quoted = JSONObject.quote(stateJson)
            runOnUiThread {
                if (::webView.isInitialized) {
                    webView.evaluateJavascript(
                        "window.dispatchEvent(new CustomEvent('wizard-native-player-state', { detail: JSON.parse($quoted) }));",
                        null,
                    )
                }
            }
        }

        rootContainer = FrameLayout(this).apply {
            setBackgroundColor(Color.parseColor("#070B12"))
            layoutParams = ViewGroup.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT,
            )
        }

        val assetLoader = WebViewAssetLoader.Builder()
            .setDomain("appassets.androidplatform.net")
            .addPathHandler("/", WebViewAssetLoader.AssetsPathHandler(this))
            .build()

        val overscanMarginPx = if (isTvDevice()) dpToPx(8) else 0

        webView = WebView(this).apply {
            setBackgroundColor(Color.parseColor("#070B12"))
            setLayerType(View.LAYER_TYPE_HARDWARE, null)
            isFocusable = true
            isFocusableInTouchMode = true
            isVerticalScrollBarEnabled = true
            isHorizontalScrollBarEnabled = false
            overScrollMode = View.OVER_SCROLL_NEVER
            setInitialScale(0)
            layoutParams = FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT,
                FrameLayout.LayoutParams.MATCH_PARENT,
            ).apply {
                if (overscanMarginPx > 0) {
                    setMargins(overscanMarginPx, overscanMarginPx, overscanMarginPx, overscanMarginPx)
                }
            }

            settings.apply {
                javaScriptEnabled = true
                domStorageEnabled = true
                databaseEnabled = true
                mediaPlaybackRequiresUserGesture = false
                mixedContentMode = WebSettings.MIXED_CONTENT_ALWAYS_ALLOW
                useWideViewPort = false
                loadWithOverviewMode = false
                textZoom = 100
                layoutAlgorithm = WebSettings.LayoutAlgorithm.NORMAL
                setSupportZoom(false)
                builtInZoomControls = false
                displayZoomControls = false
                allowFileAccess = false
                allowContentAccess = true
                cacheMode = WebSettings.LOAD_DEFAULT
                userAgentString = userAgentString.replace("; wv", "")
            }

            addJavascriptInterface(WizardTvBridge(), "WizardAndroidTV")

            webViewClient = object : WebViewClient() {
                override fun shouldInterceptRequest(
                    view: WebView?,
                    request: WebResourceRequest?,
                ): WebResourceResponse? {
                    val uri = request?.url ?: return null
                    if (uri.host == "appassets.androidplatform.net") {
                        val path = uri.path ?: "/"
                        if (path.startsWith("/api/")) return null
                        val assetResp = assetLoader.shouldInterceptRequest(uri)
                        if (assetResp != null) return assetResp
                        if (request.isForMainFrame) {
                            return assetLoader.shouldInterceptRequest(Uri.parse(ENTRY_URL))
                        }
                    }
                    return null
                }

                override fun shouldOverrideUrlLoading(
                    view: WebView?,
                    request: WebResourceRequest?,
                ): Boolean {
                    val uri = request?.url ?: return false
                    return uri.host != "appassets.androidplatform.net" &&
                        uri.scheme != "http" &&
                        uri.scheme != "https"
                }
            }

            webChromeClient = object : WebChromeClient() {
                override fun onShowCustomView(view: View?, callback: CustomViewCallback?) {
                    if (view == null) return
                    if (customView != null) {
                        callback?.onCustomViewHidden()
                        return
                    }
                    customView = view
                    customViewCallback = callback
                    webView.visibility = View.GONE
                    rootContainer.addView(
                        view,
                        FrameLayout.LayoutParams(
                            FrameLayout.LayoutParams.MATCH_PARENT,
                            FrameLayout.LayoutParams.MATCH_PARENT,
                        ),
                    )
                    hideSystemBars()
                }

                override fun onHideCustomView() {
                    exitCustomFullscreen()
                }
            }
        }

        rootContainer.addView(webView)
        rootContainer.addView(nativePlayer.containerView)
        setContentView(rootContainer)
        webView.requestFocus()
        webView.loadUrl(ENTRY_URL)
    }

    override fun onResume() {
        super.onResume()
        webView.onResume()
        webView.requestFocus()
        hideSystemBars()
    }

    override fun onPause() {
        webView.onPause()
        super.onPause()
    }

    override fun onDestroy() {
        if (::nativePlayer.isInitialized) {
            nativePlayer.release()
        }
        if (::lanPairingServer.isInitialized) {
            lanPairingServer.stop()
        }
        webView.destroy()
        super.onDestroy()
    }

    override fun dispatchKeyEvent(event: KeyEvent): Boolean {
        val keyCode = event.keyCode
        val isDown = event.action == KeyEvent.ACTION_DOWN
        val isUp = event.action == KeyEvent.ACTION_UP

        // 1. HTML Custom Fullscreen Video (ako se ikad aktivira)
        if (customView != null && (keyCode == KeyEvent.KEYCODE_BACK || keyCode == KeyEvent.KEYCODE_ESCAPE)) {
            if (isDown && event.repeatCount == 0) {
                exitCustomFullscreen()
            }
            return true
        }

        // 2. Nativni Media3 ExoPlayer Fullscreen TV način rada (OwnTV / StreamVault ponašanje)
        if (::nativePlayer.isInitialized && nativePlayer.isFullscreenActive()) {
            val handledFullscreenKey = when (keyCode) {
                KeyEvent.KEYCODE_BACK,
                KeyEvent.KEYCODE_ESCAPE,
                KeyEvent.KEYCODE_DPAD_UP,
                KeyEvent.KEYCODE_DPAD_DOWN,
                KeyEvent.KEYCODE_DPAD_LEFT,
                KeyEvent.KEYCODE_DPAD_RIGHT,
                KeyEvent.KEYCODE_DPAD_CENTER,
                KeyEvent.KEYCODE_ENTER,
                KeyEvent.KEYCODE_NUMPAD_ENTER,
                KeyEvent.KEYCODE_CHANNEL_UP,
                KeyEvent.KEYCODE_PAGE_UP,
                KeyEvent.KEYCODE_CHANNEL_DOWN,
                KeyEvent.KEYCODE_PAGE_DOWN,
                KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE,
                KeyEvent.KEYCODE_MEDIA_PLAY,
                KeyEvent.KEYCODE_MEDIA_PAUSE,
                KeyEvent.KEYCODE_MEDIA_FAST_FORWARD,
                KeyEvent.KEYCODE_MEDIA_REWIND,
                KeyEvent.KEYCODE_INFO,
                KeyEvent.KEYCODE_GUIDE,
                KeyEvent.KEYCODE_MENU -> true
                else -> false
            }

            if (handledFullscreenKey) {
                if (isDown) {
                    when (keyCode) {
                        KeyEvent.KEYCODE_BACK, KeyEvent.KEYCODE_ESCAPE -> {
                            if (event.repeatCount == 0) {
                                nativePlayer.setFullscreen(false)
                                dispatchTvKeyToJs("native_exit_fullscreen")
                            }
                        }
                        KeyEvent.KEYCODE_DPAD_UP, KeyEvent.KEYCODE_CHANNEL_UP, KeyEvent.KEYCODE_PAGE_UP -> {
                            dispatchRemoteActionToJs("channel_up")
                            nativePlayer.showHud(5500L)
                        }
                        KeyEvent.KEYCODE_DPAD_DOWN, KeyEvent.KEYCODE_CHANNEL_DOWN, KeyEvent.KEYCODE_PAGE_DOWN -> {
                            dispatchRemoteActionToJs("channel_down")
                            nativePlayer.showHud(5500L)
                        }
                        KeyEvent.KEYCODE_DPAD_LEFT -> {
                            if (event.repeatCount == 0) {
                                nativePlayer.setFullscreen(false)
                                dispatchTvKeyToJs("native_open_list")
                            }
                        }
                        KeyEvent.KEYCODE_DPAD_RIGHT, KeyEvent.KEYCODE_MEDIA_FAST_FORWARD -> {
                            nativePlayer.seekRelativeMs(10_000L)
                            nativePlayer.showHud(4500L)
                        }
                        KeyEvent.KEYCODE_MEDIA_REWIND -> {
                            nativePlayer.seekRelativeMs(-10_000L)
                            nativePlayer.showHud(4500L)
                        }
                        KeyEvent.KEYCODE_DPAD_CENTER,
                        KeyEvent.KEYCODE_ENTER,
                        KeyEvent.KEYCODE_NUMPAD_ENTER,
                        KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE,
                        KeyEvent.KEYCODE_MEDIA_PLAY,
                        KeyEvent.KEYCODE_MEDIA_PAUSE -> {
                            if (event.repeatCount == 0) {
                                nativePlayer.togglePlayPause()
                            }
                        }
                        KeyEvent.KEYCODE_INFO, KeyEvent.KEYCODE_GUIDE, KeyEvent.KEYCODE_MENU -> {
                            if (event.repeatCount == 0) {
                                nativePlayer.showHud(6000L)
                            }
                        }
                    }
                }
                if (isDown || isUp) return true
            }
        }

        // 3. Unos teksta (pretraga kanala, URL, PIN): prepusti tipkovnici osim BACK i ▲/▼ za izlaz iz polja
        if (isTextInputFocused) {
            if (keyCode == KeyEvent.KEYCODE_BACK || keyCode == KeyEvent.KEYCODE_ESCAPE) {
                if (isDown && event.repeatCount == 0) {
                    handleBackNavigation()
                }
                return true
            }
            if (keyCode == KeyEvent.KEYCODE_DPAD_UP || keyCode == KeyEvent.KEYCODE_DPAD_DOWN) {
                if (isDown) {
                    dispatchRemoteActionToJs(if (keyCode == KeyEvent.KEYCODE_DPAD_UP) "up" else "down")
                }
                return true
            }
            return super.dispatchKeyEvent(event)
        }

        // 4. Glavni TV D-pad i medijske tipke — izravno u naš prostorni navigator (bez Chromium konflikta)
        val mappedAction = when (keyCode) {
            KeyEvent.KEYCODE_DPAD_UP -> "up"
            KeyEvent.KEYCODE_DPAD_DOWN -> "down"
            KeyEvent.KEYCODE_DPAD_LEFT -> "left"
            KeyEvent.KEYCODE_DPAD_RIGHT -> "right"
            KeyEvent.KEYCODE_DPAD_CENTER,
            KeyEvent.KEYCODE_ENTER,
            KeyEvent.KEYCODE_NUMPAD_ENTER -> "ok"
            KeyEvent.KEYCODE_CHANNEL_UP, KeyEvent.KEYCODE_PAGE_UP -> "channel_up"
            KeyEvent.KEYCODE_CHANNEL_DOWN, KeyEvent.KEYCODE_PAGE_DOWN -> "channel_down"
            KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE -> "play_pause"
            KeyEvent.KEYCODE_MEDIA_PLAY -> "play"
            KeyEvent.KEYCODE_MEDIA_PAUSE -> "pause"
            KeyEvent.KEYCODE_MEDIA_STOP -> "stop"
            KeyEvent.KEYCODE_MEDIA_FAST_FORWARD -> "seek_forward"
            KeyEvent.KEYCODE_MEDIA_REWIND -> "seek_backward"
            KeyEvent.KEYCODE_MENU -> "menu"
            KeyEvent.KEYCODE_INFO, KeyEvent.KEYCODE_GUIDE -> "info"
            else -> null
        }

        if (keyCode == KeyEvent.KEYCODE_BACK || keyCode == KeyEvent.KEYCODE_ESCAPE) {
            if (isDown && event.repeatCount == 0) {
                handleBackNavigation()
            }
            return true
        }

        if (mappedAction != null) {
            if (isDown) {
                val ignoreRepeat = mappedAction == "ok" ||
                    mappedAction == "menu" ||
                    mappedAction == "info" ||
                    mappedAction == "play_pause" ||
                    mappedAction == "play" ||
                    mappedAction == "pause" ||
                    mappedAction == "stop"
                if (!ignoreRepeat || event.repeatCount == 0) {
                    dispatchRemoteActionToJs(mappedAction)
                }
            }
            if (isDown || isUp) return true
        }

        return super.dispatchKeyEvent(event)
    }

    private fun isTvDevice(): Boolean {
        val uiModeManager = getSystemService(Context.UI_MODE_SERVICE) as? UiModeManager
        return uiModeManager?.currentModeType == Configuration.UI_MODE_TYPE_TELEVISION
    }

    private fun dpToPx(dp: Int): Int {
        return TypedValue.applyDimension(
            TypedValue.COMPLEX_UNIT_DIP,
            dp.toFloat(),
            resources.displayMetrics,
        ).toInt()
    }

    private fun exitCustomFullscreen() {
        val active = customView ?: return
        rootContainer.removeView(active)
        customView = null
        customViewCallback?.onCustomViewHidden()
        customViewCallback = null
        webView.visibility = View.VISIBLE
        webView.requestFocus()
        hideSystemBars()
    }

    private fun handleBackNavigation() {
        if (customView != null) {
            exitCustomFullscreen()
            return
        }
        if (::nativePlayer.isInitialized && nativePlayer.isFullscreenActive()) {
            nativePlayer.setFullscreen(false)
            dispatchTvKeyToJs("native_exit_fullscreen")
            return
        }
        webView.evaluateJavascript(
            "(function(){ if (typeof window.__wizardHandleTvBack === 'function' && window.__wizardHandleTvBack()) return true; if (typeof window.__wizardHandleRemoteKey === 'function' && window.__wizardHandleRemoteKey('back')) return true; return false; })()",
        ) { result ->
            val handledByJs = result == "true"
            if (handledByJs) return@evaluateJavascript
            if (webView.canGoBack()) {
                webView.goBack()
                return@evaluateJavascript
            }
            val now = System.currentTimeMillis()
            if (now - lastBackPressedMs < 2000L) {
                finish()
            } else {
                lastBackPressedMs = now
                Toast.makeText(
                    this,
                    "Pritisnite Natrag još jednom za izlaz",
                    Toast.LENGTH_SHORT,
                ).show()
            }
        }
    }

    private fun dispatchRemoteActionToJs(action: String) {
        val safeAction = action.replace("'", "")
        webView.evaluateJavascript(
            "(function(){ if (typeof window.__wizardHandleRemoteKey === 'function') { return Boolean(window.__wizardHandleRemoteKey('$safeAction')); } window.dispatchEvent(new CustomEvent('wizard-tv-key', { detail: { key: '$safeAction' } })); return true; })()",
            null,
        )
    }

    private fun dispatchTvKeyToJs(key: String) {
        val safeKey = key.replace("'", "")
        webView.evaluateJavascript(
            "window.dispatchEvent(new CustomEvent('wizard-tv-key', { detail: { key: '$safeKey' } }));",
            null,
        )
    }

    private fun hideSystemBars() {
        val controller = WindowInsetsControllerCompat(window, window.decorView)
        controller.systemBarsBehavior =
            WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
        controller.hide(WindowInsetsCompat.Type.systemBars())
    }

    inner class WizardTvBridge {
        private val prefs by lazy {
            getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
        }

        @JavascriptInterface
        fun getPlatform(): String = "android_tv"

        @JavascriptInterface
        fun getBackendUrl(): String {
            return prefs.getString(KEY_BACKEND_URL, DEFAULT_BACKEND_URL) ?: DEFAULT_BACKEND_URL
        }

        @JavascriptInterface
        fun setBackendUrl(url: String) {
            val cleaned = url.trim().trimEnd('/')
            if (cleaned.isEmpty()) {
                prefs.edit().remove(KEY_BACKEND_URL).apply()
            } else if (cleaned.startsWith("http://") || cleaned.startsWith("https://")) {
                prefs.edit().putString(KEY_BACKEND_URL, cleaned).apply()
            }
        }

        @JavascriptInterface
        fun setTextInputFocused(focused: Boolean) {
            isTextInputFocused = focused
        }

        @JavascriptInterface
        fun showToast(message: String) {
            runOnUiThread {
                Toast.makeText(this@MainActivity, message, Toast.LENGTH_SHORT).show()
            }
        }

        @JavascriptInterface
        fun exitApp() {
            runOnUiThread { finish() }
        }

        @JavascriptInterface
        fun startLanPairing(): String {
            return lanPairingServer.start().toString()
        }

        @JavascriptInterface
        fun stopLanPairing() {
            lanPairingServer.stop()
        }

        @JavascriptInterface
        fun getLanPairingStatus(): String {
            return lanPairingServer.getStatusJson().toString()
        }

        // --- Media3 Native ExoPlayer Bridge ---

        @JavascriptInterface
        fun playNativeStream(
            url: String,
            title: String,
            channelNum: Int,
            formatHint: String,
            epgNow: String,
            epgNext: String,
            isLive: Boolean,
        ) {
            runOnUiThread {
                if (::nativePlayer.isInitialized) {
                    nativePlayer.playStream(
                        url = url,
                        title = title,
                        channelNum = channelNum,
                        formatHint = formatHint,
                        epgNow = epgNow,
                        epgNext = epgNext,
                        isLive = isLive,
                    )
                }
            }
        }

        @JavascriptInterface
        fun updateNativeStreamMeta(
            title: String,
            channelNum: Int,
            epgNow: String,
            epgNext: String,
        ) {
            runOnUiThread {
                if (::nativePlayer.isInitialized) {
                    nativePlayer.updateMetadata(title, channelNum, epgNow, epgNext)
                }
            }
        }

        @JavascriptInterface
        fun stopNativeStream() {
            runOnUiThread {
                if (::nativePlayer.isInitialized) {
                    nativePlayer.stop()
                }
            }
        }

        @JavascriptInterface
        fun retryNativeStream() {
            runOnUiThread {
                if (::nativePlayer.isInitialized) {
                    nativePlayer.retry()
                }
            }
        }

        @JavascriptInterface
        fun setNativePlayerBounds(
            leftPx: Int,
            topPx: Int,
            widthPx: Int,
            heightPx: Int,
            visible: Boolean,
        ) {
            runOnUiThread {
                if (::nativePlayer.isInitialized && ::webView.isInitialized) {
                    val offsetLeft = webView.left + leftPx
                    val offsetTop = webView.top + topPx
                    nativePlayer.setBounds(offsetLeft, offsetTop, widthPx, heightPx, visible)
                }
            }
        }

        @JavascriptInterface
        fun setNativeFullscreen(fullscreen: Boolean) {
            runOnUiThread {
                if (::nativePlayer.isInitialized) {
                    nativePlayer.setFullscreen(fullscreen)
                }
            }
        }

        @JavascriptInterface
        fun toggleNativePlayPause() {
            runOnUiThread {
                if (::nativePlayer.isInitialized) {
                    nativePlayer.togglePlayPause()
                }
            }
        }

        @JavascriptInterface
        fun setNativeMuted(muted: Boolean) {
            runOnUiThread {
                if (::nativePlayer.isInitialized) {
                    nativePlayer.setMuted(muted)
                }
            }
        }

        @JavascriptInterface
        fun seekNativeToMs(positionMs: Long) {
            runOnUiThread {
                if (::nativePlayer.isInitialized) {
                    nativePlayer.seekToMs(positionMs)
                }
            }
        }

        @JavascriptInterface
        fun seekNativeRelativeMs(deltaMs: Long) {
            runOnUiThread {
                if (::nativePlayer.isInitialized) {
                    nativePlayer.seekRelativeMs(deltaMs)
                }
            }
        }
    }
}
