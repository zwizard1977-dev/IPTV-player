package com.wizardiptv.firetv

import android.content.Context
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.net.Uri
import android.os.Handler
import android.os.Looper
import android.text.TextUtils
import android.util.TypedValue
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.ProgressBar
import android.widget.TextView
import androidx.annotation.OptIn
import androidx.media3.common.AudioAttributes
import androidx.media3.common.C
import androidx.media3.common.MediaItem
import androidx.media3.common.MimeTypes
import androidx.media3.common.PlaybackException
import androidx.media3.common.Player
import androidx.media3.common.VideoSize
import androidx.media3.common.util.UnstableApi
import androidx.media3.datasource.okhttp.OkHttpDataSource
import androidx.media3.exoplayer.DefaultLoadControl
import androidx.media3.exoplayer.DefaultRenderersFactory
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.exoplayer.source.DefaultMediaSourceFactory
import androidx.media3.extractor.DefaultExtractorsFactory
import androidx.media3.extractor.ts.DefaultTsPayloadReaderFactory
import androidx.media3.ui.AspectRatioFrameLayout
import androidx.media3.ui.PlayerView
import okhttp3.OkHttpClient
import org.json.JSONObject
import java.util.concurrent.TimeUnit

/**
 * Nativni Android Media3 ExoPlayer za Wizard IPTV na Android TV / Fire TV uređajima.
 * Reproducira HLS (.m3u8), MPEG-TS (.ts), DASH (.mpd), RTSP, MP4 i MKV izravno s TV Boxa
 * pomoću hardverskog dekodera (H.264 / H.265 HEVC 4K / AC-3 / AAC) bez proxy/FFmpeg uskog grla.
 */
@OptIn(UnstableApi::class)
class NativeExoPlayerController(
    private val context: Context,
    private val onStateJson: (String) -> Unit,
) {
    val containerView: FrameLayout = FrameLayout(context).apply {
        setBackgroundColor(Color.BLACK)
        visibility = View.GONE
        isFocusable = false
        isFocusableInTouchMode = false
    }

    private val playerView: PlayerView
    private val loadingSpinner: ProgressBar
    private val errorOverlay: LinearLayout
    private val errorTitleView: TextView
    private val errorDetailView: TextView
    private val hudOverlay: LinearLayout
    private val hudChannelView: TextView
    private val hudEpgView: TextView
    private val hudMetaView: TextView

    private val mainHandler = Handler(Looper.getMainLooper())
    private val okHttpClient: OkHttpClient = OkHttpClient.Builder()
        .connectTimeout(15, TimeUnit.SECONDS)
        .readTimeout(20, TimeUnit.SECONDS)
        .followRedirects(true)
        .followSslRedirects(true)
        .retryOnConnectionFailure(true)
        .build()

    private var exoPlayer: ExoPlayer? = null
    private var currentUrl: String = ""
    private var currentTitle: String = ""
    private var currentChannelNum: Int = 0
    private var currentEpgNow: String = ""
    private var currentEpgNext: String = ""
    private var currentFormatHint: String = "auto"
    private var isLiveStream: Boolean = true
    private var retriedMimeMode: String? = null
    private var isFullscreen: Boolean = false
    private var isPlayerVisibleByWeb: Boolean = false
    private var inlineLeftPx: Int = 0
    private var inlineTopPx: Int = 0
    private var inlineWidthPx: Int = 0
    private var inlineHeightPx: Int = 0
    private var videoWidth: Int = 0
    private var videoHeight: Int = 0
    private var lastErrorMessage: String? = null

    private val hideHudRunnable = Runnable {
        hudOverlay.animate().alpha(0f).setDuration(220).withEndAction {
            hudOverlay.visibility = View.GONE
            hudOverlay.alpha = 1f
        }.start()
    }

    private val positionTicker = object : Runnable {
        override fun run() {
            emitState()
            if (exoPlayer != null && currentUrl.isNotEmpty()) {
                mainHandler.postDelayed(this, 1000L)
            }
        }
    }

    init {
        playerView = PlayerView(context).apply {
            useController = false
            resizeMode = AspectRatioFrameLayout.RESIZE_MODE_FIT
            setKeepContentOnPlayerReset(false)
            setShutterBackgroundColor(Color.BLACK)
            isFocusable = false
            isFocusableInTouchMode = false
            layoutParams = FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT,
                FrameLayout.LayoutParams.MATCH_PARENT,
            )
        }
        containerView.addView(playerView)

        loadingSpinner = ProgressBar(context).apply {
            isIndeterminate = true
            visibility = View.GONE
            val sizePx = dp(46)
            layoutParams = FrameLayout.LayoutParams(sizePx, sizePx, Gravity.CENTER)
        }
        containerView.addView(loadingSpinner)

        errorOverlay = LinearLayout(context).apply {
            orientation = LinearLayout.VERTICAL
            gravity = Gravity.CENTER
            setBackgroundColor(Color.parseColor("#D9080B12"))
            setPadding(dp(24), dp(24), dp(24), dp(24))
            visibility = View.GONE
            layoutParams = FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT,
                FrameLayout.LayoutParams.MATCH_PARENT,
            )
        }
        errorTitleView = TextView(context).apply {
            setTextColor(Color.parseColor("#F87171"))
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 15f)
            setTypeface(null, Typeface.BOLD)
            gravity = Gravity.CENTER
        }
        errorDetailView = TextView(context).apply {
            setTextColor(Color.parseColor("#CBD5E1"))
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 12f)
            gravity = Gravity.CENTER
            setPadding(0, dp(8), 0, 0)
        }
        errorOverlay.addView(errorTitleView)
        errorOverlay.addView(errorDetailView)
        containerView.addView(errorOverlay)

        hudOverlay = LinearLayout(context).apply {
            orientation = LinearLayout.VERTICAL
            visibility = View.GONE
            background = GradientDrawable(
                GradientDrawable.Orientation.BOTTOM_TOP,
                intArrayOf(
                    Color.parseColor("#EB05080F"),
                    Color.parseColor("#BF05080F"),
                    Color.TRANSPARENT,
                ),
            )
            setPadding(dp(28), dp(42), dp(28), dp(24))
            layoutParams = FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT,
                FrameLayout.LayoutParams.WRAP_CONTENT,
                Gravity.BOTTOM,
            )
        }
        hudChannelView = TextView(context).apply {
            setTextColor(Color.WHITE)
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 20f)
            setTypeface(null, Typeface.BOLD)
            maxLines = 1
            ellipsize = TextUtils.TruncateAt.END
        }
        hudEpgView = TextView(context).apply {
            setTextColor(Color.parseColor("#CBD5E1"))
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 14f)
            maxLines = 2
            ellipsize = TextUtils.TruncateAt.END
            setPadding(0, dp(4), 0, 0)
        }
        hudMetaView = TextView(context).apply {
            setTextColor(Color.parseColor("#93C5FD"))
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 12f)
            setPadding(0, dp(6), 0, 0)
        }
        hudOverlay.addView(hudChannelView)
        hudOverlay.addView(hudEpgView)
        hudOverlay.addView(hudMetaView)
        containerView.addView(hudOverlay)
    }

    fun playStream(
        url: String,
        title: String,
        channelNum: Int,
        formatHint: String,
        epgNow: String,
        epgNext: String,
        isLive: Boolean,
    ) {
        val trimmed = url.trim()
        if (trimmed.isEmpty()) {
            stop()
            return
        }
        val sameStream = trimmed == currentUrl && exoPlayer != null && lastErrorMessage == null
        currentUrl = trimmed
        currentTitle = title.ifBlank { "Wizard IPTV" }
        currentChannelNum = channelNum
        currentFormatHint = formatHint.lowercase()
        currentEpgNow = epgNow
        currentEpgNext = epgNext
        isLiveStream = isLive
        updateHudTexts()

        if (sameStream) {
            if (isFullscreen) showHud(5500L)
            emitState()
            return
        }

        retriedMimeMode = null
        lastErrorMessage = null
        errorOverlay.visibility = View.GONE
        loadingSpinner.visibility = View.VISIBLE
        prepareAndPlay(trimmed, resolveInitialMimeType(trimmed, currentFormatHint))
        if (isFullscreen) showHud(5500L)
    }

    fun updateMetadata(
        title: String,
        channelNum: Int,
        epgNow: String,
        epgNext: String,
    ) {
        if (title.isNotBlank()) currentTitle = title
        if (channelNum > 0) currentChannelNum = channelNum
        currentEpgNow = epgNow
        currentEpgNext = epgNext
        updateHudTexts()
    }

    fun setFullscreen(fullscreen: Boolean) {
        isFullscreen = fullscreen
        applyBounds()
        if (fullscreen) {
            showHud(5500L)
        } else {
            mainHandler.removeCallbacks(hideHudRunnable)
            hudOverlay.visibility = View.GONE
        }
        emitState()
    }

    fun isFullscreenActive(): Boolean = isFullscreen

    fun setBounds(leftPx: Int, topPx: Int, widthPx: Int, heightPx: Int, visible: Boolean) {
        inlineLeftPx = leftPx
        inlineTopPx = topPx
        inlineWidthPx = widthPx
        inlineHeightPx = heightPx
        isPlayerVisibleByWeb = visible
        applyBounds()
    }

    fun togglePlayPause(): Boolean {
        val player = exoPlayer ?: return false
        val nextPlay = !player.isPlaying
        player.playWhenReady = nextPlay
        if (isFullscreen) showHud(5000L)
        emitState()
        return nextPlay
    }

    fun setMuted(muted: Boolean) {
        exoPlayer?.volume = if (muted) 0f else 1f
        emitState()
    }

    fun seekToMs(positionMs: Long) {
        val player = exoPlayer ?: return
        if (player.isCurrentMediaItemSeekable) {
            player.seekTo(positionMs.coerceAtLeast(0L))
            emitState()
        }
    }

    fun seekRelativeMs(deltaMs: Long) {
        val player = exoPlayer ?: return
        if (player.isCurrentMediaItemSeekable) {
            val dur = player.duration.takeIf { it != C.TIME_UNSET && it > 0 } ?: Long.MAX_VALUE
            val target = (player.currentPosition + deltaMs).coerceIn(0L, dur)
            player.seekTo(target)
            if (isFullscreen) showHud(4000L)
            emitState()
        }
    }

    fun showHud(durationMs: Long = 5000L) {
        if (currentUrl.isEmpty()) return
        updateHudTexts()
        mainHandler.removeCallbacks(hideHudRunnable)
        hudOverlay.animate().cancel()
        hudOverlay.alpha = 1f
        hudOverlay.visibility = View.VISIBLE
        if (durationMs > 0) {
            mainHandler.postDelayed(hideHudRunnable, durationMs)
        }
    }

    fun retry() {
        if (currentUrl.isEmpty()) return
        retriedMimeMode = null
        lastErrorMessage = null
        errorOverlay.visibility = View.GONE
        loadingSpinner.visibility = View.VISIBLE
        prepareAndPlay(currentUrl, resolveInitialMimeType(currentUrl, currentFormatHint))
    }

    fun stop() {
        currentUrl = ""
        lastErrorMessage = null
        videoWidth = 0
        videoHeight = 0
        mainHandler.removeCallbacks(positionTicker)
        mainHandler.removeCallbacks(hideHudRunnable)
        loadingSpinner.visibility = View.GONE
        errorOverlay.visibility = View.GONE
        hudOverlay.visibility = View.GONE
        playerView.player = null
        exoPlayer?.release()
        exoPlayer = null
        isPlayerVisibleByWeb = false
        if (isFullscreen) isFullscreen = false
        containerView.visibility = View.GONE
        emitState()
    }

    fun release() {
        stop()
    }

    private fun applyBounds() {
        if (isFullscreen && currentUrl.isNotEmpty()) {
            val lp = FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT,
            )
            containerView.layoutParams = lp
            containerView.visibility = View.VISIBLE
            containerView.bringToFront()
            return
        }

        if (!isPlayerVisibleByWeb || currentUrl.isEmpty() || inlineWidthPx < 24 || inlineHeightPx < 24) {
            containerView.visibility = View.GONE
            return
        }

        val lp = FrameLayout.LayoutParams(inlineWidthPx, inlineHeightPx).apply {
            leftMargin = inlineLeftPx.coerceAtLeast(0)
            topMargin = inlineTopPx.coerceAtLeast(0)
        }
        containerView.layoutParams = lp
        containerView.visibility = View.VISIBLE
    }

    private fun resolveInitialMimeType(url: String, hint: String): String? {
        val lower = url.substringBefore('?').lowercase()
        return when {
            lower.endsWith(".m3u8") || hint == "m3u8" -> MimeTypes.APPLICATION_M3U8
            lower.endsWith(".mpd") || hint == "dash" -> MimeTypes.APPLICATION_MPD
            url.startsWith("rtsp://", ignoreCase = true) ||
                url.startsWith("rtsps://", ignoreCase = true) ||
                hint == "rtsp" -> MimeTypes.APPLICATION_RTSP
            lower.endsWith(".ts") || hint == "ts" -> MimeTypes.VIDEO_MP2T
            else -> null
        }
    }

    private fun ensurePlayer(): ExoPlayer {
        val existing = exoPlayer
        if (existing != null) return existing

        val dataSourceFactory = OkHttpDataSource.Factory(okHttpClient)
            .setUserAgent("VLC/3.0.20 LibVLC/3.0.20")

        val extractorsFactory = DefaultExtractorsFactory()
            .setConstantBitrateSeekingEnabled(true)
            .setTsExtractorFlags(
                DefaultTsPayloadReaderFactory.FLAG_DETECT_ACCESS_UNITS or
                    DefaultTsPayloadReaderFactory.FLAG_ALLOW_NON_IDR_KEYFRAMES or
                    DefaultTsPayloadReaderFactory.FLAG_IGNORE_SPLICE_INFO_STREAM,
            )
            .setTsExtractorTimestampSearchBytes(600 * 1024)

        val mediaSourceFactory = DefaultMediaSourceFactory(dataSourceFactory, extractorsFactory)

        val renderersFactory = DefaultRenderersFactory(context)
            .setExtensionRendererMode(DefaultRenderersFactory.EXTENSION_RENDERER_MODE_PREFER)
            .setEnableDecoderFallback(true)

        val loadControl = DefaultLoadControl.Builder()
            .setBufferDurationsMs(
                2_500, // minBufferMs
                25_000, // maxBufferMs
                800, // bufferForPlaybackMs — brzo prebacivanje kanala
                1_500, // bufferForPlaybackAfterRebufferMs
            )
            .setPrioritizeTimeOverSizeThresholds(true)
            .build()

        val player = ExoPlayer.Builder(context, renderersFactory)
            .setMediaSourceFactory(mediaSourceFactory)
            .setLoadControl(loadControl)
            .build().apply {
                setAudioAttributes(
                    AudioAttributes.Builder()
                        .setUsage(C.USAGE_MEDIA)
                        .setContentType(C.AUDIO_CONTENT_TYPE_MOVIE)
                        .build(),
                    true,
                )
                setHandleAudioBecomingNoisy(true)
                addListener(object : Player.Listener {
                    override fun onPlaybackStateChanged(playbackState: Int) {
                        when (playbackState) {
                            Player.STATE_BUFFERING -> {
                                loadingSpinner.visibility = View.VISIBLE
                            }
                            Player.STATE_READY -> {
                                loadingSpinner.visibility = View.GONE
                                lastErrorMessage = null
                                errorOverlay.visibility = View.GONE
                            }
                            Player.STATE_ENDED -> {
                                loadingSpinner.visibility = View.GONE
                                if (isLiveStream && currentUrl.isNotEmpty() && retriedMimeMode != "ended_reconnect") {
                                    retriedMimeMode = "ended_reconnect"
                                    prepareAndPlay(currentUrl, resolveInitialMimeType(currentUrl, currentFormatHint))
                                }
                            }
                            Player.STATE_IDLE -> {
                                loadingSpinner.visibility = View.GONE
                            }
                        }
                        updateHudTexts()
                        emitState()
                    }

                    override fun onIsPlayingChanged(isPlaying: Boolean) {
                        if (isPlaying) {
                            loadingSpinner.visibility = View.GONE
                        }
                        updateHudTexts()
                        emitState()
                    }

                    override fun onVideoSizeChanged(size: VideoSize) {
                        if (size.width > 0 && size.height > 0) {
                            videoWidth = size.width
                            videoHeight = size.height
                            updateHudTexts()
                            emitState()
                        }
                    }

                    override fun onPlayerError(error: PlaybackException) {
                        loadingSpinner.visibility = View.GONE
                        val url = currentUrl
                        if (url.isNotEmpty() && retriedMimeMode == null) {
                            val currentMime = resolveInitialMimeType(url, currentFormatHint)
                            if (currentMime != MimeTypes.APPLICATION_M3U8) {
                                retriedMimeMode = MimeTypes.APPLICATION_M3U8
                                loadingSpinner.visibility = View.VISIBLE
                                prepareAndPlay(url, MimeTypes.APPLICATION_M3U8)
                                return
                            }
                        } else if (url.isNotEmpty() && retriedMimeMode == MimeTypes.APPLICATION_M3U8) {
                            retriedMimeMode = "auto"
                            loadingSpinner.visibility = View.VISIBLE
                            prepareAndPlay(url, null)
                            return
                        }

                        val msg = when (error.errorCode) {
                            PlaybackException.ERROR_CODE_IO_NETWORK_CONNECTION_FAILED,
                            PlaybackException.ERROR_CODE_IO_NETWORK_CONNECTION_TIMEOUT ->
                                "Nema mrežne veze ili poslužitelj streama ne odgovara."
                            PlaybackException.ERROR_CODE_IO_BAD_HTTP_STATUS ->
                                "Poslužitelj streama odbio je zahtjev (HTTP greška ili zauzet račun)."
                            PlaybackException.ERROR_CODE_PARSING_CONTAINER_UNSUPPORTED,
                            PlaybackException.ERROR_CODE_PARSING_CONTAINER_MALFORMED ->
                                "Nepoznat format streama na ovom linku."
                            else ->
                                "Reprodukcija nije uspjela (${error.errorCodeName})."
                        }
                        lastErrorMessage = msg
                        errorTitleView.text = "Stream trenutačno nije dostupan"
                        errorDetailView.text = msg
                        errorOverlay.visibility = View.VISIBLE
                        emitState()
                    }
                })
            }

        exoPlayer = player
        playerView.player = player
        return player
    }

    private fun prepareAndPlay(url: String, mimeType: String?) {
        val player = ensurePlayer()
        videoWidth = 0
        videoHeight = 0

        val itemBuilder = MediaItem.Builder()
            .setUri(Uri.parse(url))
        if (!mimeType.isNullOrBlank()) {
            itemBuilder.setMimeType(mimeType)
        }
        if (isLiveStream) {
            itemBuilder.setLiveConfiguration(
                MediaItem.LiveConfiguration.Builder()
                    .setTargetOffsetMs(4_000L)
                    .setMinPlaybackSpeed(0.96f)
                    .setMaxPlaybackSpeed(1.04f)
                    .build(),
            )
        }

        player.setMediaItem(itemBuilder.build())
        player.prepare()
        player.playWhenReady = true
        mainHandler.removeCallbacks(positionTicker)
        mainHandler.post(positionTicker)
        emitState()
    }

    private fun updateHudTexts() {
        val prefix = if (currentChannelNum > 0) String.format("%03d · ", currentChannelNum) else ""
        hudChannelView.text = "$prefix$currentTitle"

        val epgText = buildString {
            if (currentEpgNow.isNotBlank()) {
                append("Sada: ").append(currentEpgNow)
            }
            if (currentEpgNext.isNotBlank()) {
                if (isNotEmpty()) append("   |   ")
                append("Slijedi: ").append(currentEpgNext)
            }
        }
        hudEpgView.text = epgText
        hudEpgView.visibility = if (epgText.isNotEmpty()) View.VISIBLE else View.GONE

        val resTag = when {
            videoHeight >= 2100 || videoWidth >= 3800 -> "4K UHD"
            videoHeight >= 1060 || videoWidth >= 1900 -> "FHD 1080p"
            videoHeight >= 700 || videoWidth >= 1260 -> "HD 720p"
            videoWidth > 0 -> "SD ${videoWidth}x$videoHeight"
            else -> "ExoPlayer"
        }
        val playState = if (exoPlayer?.isPlaying == true) "UŽIVO" else "PAUZA"
        hudMetaView.text = "$playState · $resTag · ▲▼ Kanal · OK Pauza · ◄ Lista · Natrag Izlaz"
    }

    private fun emitState() {
        val player = exoPlayer
        val durationMs = player?.duration?.takeIf { it != C.TIME_UNSET && it > 0 } ?: 0L
        val posMs = player?.currentPosition?.takeIf { it >= 0 } ?: 0L
        val json = JSONObject().apply {
            put("active", currentUrl.isNotEmpty())
            put("url", currentUrl)
            put("isPlaying", player?.isPlaying == true)
            put("isBuffering", player?.playbackState == Player.STATE_BUFFERING)
            put("isFullscreen", isFullscreen)
            put("isMuted", (player?.volume ?: 1f) == 0f)
            put("videoWidth", videoWidth)
            put("videoHeight", videoHeight)
            put("currentTimeSec", posMs / 1000.0)
            put("durationSec", durationMs / 1000.0)
            if (lastErrorMessage != null) {
                put("error", lastErrorMessage)
            }
        }
        onStateJson(json.toString())
    }

    private fun dp(value: Int): Int {
        return TypedValue.applyDimension(
            TypedValue.COMPLEX_UNIT_DIP,
            value.toFloat(),
            context.resources.displayMetrics,
        ).toInt()
    }
}
