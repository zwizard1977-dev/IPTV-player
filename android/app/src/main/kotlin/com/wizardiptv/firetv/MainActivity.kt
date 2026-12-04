package com.wizardiptv.firetv

import android.annotation.SuppressLint
import android.content.Context
import android.graphics.Color
import android.net.Uri
import android.os.Bundle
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
    private var customView: View? = null
    private var customViewCallback: WebChromeClient.CustomViewCallback? = null
    private var lastBackPressedMs: Long = 0L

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
        WindowCompat.setDecorFitsSystemWindows(window, false)
        hideSystemBars()

        lanPairingServer = LanPairingServer(applicationContext) { payload ->
            val quotedJson = JSONObject.quote(payload.toString())
            runOnUiThread {
                if (::webView.isInitialized) {
                    webView.evaluateJavascript(
                        "window.dispatchEvent(new CustomEvent('wizard-lan-import', { detail: JSON.parse($quotedJson) }));",
                        null
                    )
                }
            }
        }

        rootContainer = FrameLayout(this).apply {
            setBackgroundColor(Color.parseColor("#070B12"))
            layoutParams = ViewGroup.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT
            )
        }

        val assetLoader = WebViewAssetLoader.Builder()
            .setDomain("appassets.androidplatform.net")
            .addPathHandler("/", WebViewAssetLoader.AssetsPathHandler(this))
            .build()

        webView = WebView(this).apply {
            setBackgroundColor(Color.parseColor("#070B12"))
            setLayerType(View.LAYER_TYPE_HARDWARE, null)
            isFocusable = true
            isFocusableInTouchMode = true
            isVerticalScrollBarEnabled = true
            isHorizontalScrollBarEnabled = false
            overScrollMode = View.OVER_SCROLL_IF_CONTENT_SCROLLS
            layoutParams = FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT,
                FrameLayout.LayoutParams.MATCH_PARENT
            )

            settings.apply {
                javaScriptEnabled = true
                domStorageEnabled = true
                databaseEnabled = true
                mediaPlaybackRequiresUserGesture = false
                mixedContentMode = WebSettings.MIXED_CONTENT_ALWAYS_ALLOW
                useWideViewPort = true
                loadWithOverviewMode = true
                layoutAlgorithm = WebSettings.LayoutAlgorithm.NORMAL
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
                    request: WebResourceRequest?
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
                    request: WebResourceRequest?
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
                            FrameLayout.LayoutParams.MATCH_PARENT
                        )
                    )
                    hideSystemBars()
                }

                override fun onHideCustomView() {
                    exitCustomFullscreen()
                }
            }
        }

        rootContainer.addView(webView)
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
        if (::lanPairingServer.isInitialized) {
            lanPairingServer.stop()
        }
        webView.destroy()
        super.onDestroy()
    }

    override fun dispatchKeyEvent(event: KeyEvent): Boolean {
        if (event.action == KeyEvent.ACTION_DOWN) {
            when (event.keyCode) {
                KeyEvent.KEYCODE_BACK -> {
                    handleBackNavigation()
                    return true
                }
                KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE -> {
                    dispatchTvKeyToJs("play_pause")
                    return true
                }
                KeyEvent.KEYCODE_MEDIA_PLAY -> {
                    dispatchTvKeyToJs("play")
                    return true
                }
                KeyEvent.KEYCODE_MEDIA_PAUSE -> {
                    dispatchTvKeyToJs("pause")
                    return true
                }
                KeyEvent.KEYCODE_CHANNEL_UP -> {
                    dispatchTvKeyToJs("channel_up")
                    return true
                }
                KeyEvent.KEYCODE_CHANNEL_DOWN -> {
                    dispatchTvKeyToJs("channel_down")
                    return true
                }
                KeyEvent.KEYCODE_MENU -> {
                    dispatchTvKeyToJs("menu")
                    return true
                }
                KeyEvent.KEYCODE_INFO -> {
                    dispatchTvKeyToJs("info")
                    return true
                }
            }
        }
        return super.dispatchKeyEvent(event)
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
        webView.evaluateJavascript(
            "(function(){ return typeof window.__wizardHandleTvBack === 'function' ? Boolean(window.__wizardHandleTvBack()) : false; })()"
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
                    Toast.LENGTH_SHORT
                ).show()
            }
        }
    }

    private fun dispatchTvKeyToJs(key: String) {
        val safeKey = key.replace("'", "")
        webView.evaluateJavascript(
            "window.dispatchEvent(new CustomEvent('wizard-tv-key', { detail: { key: '$safeKey' } }));",
            null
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
    }
}
