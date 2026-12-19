package com.bookorbit.drive

import android.annotation.SuppressLint
import android.content.Intent
import android.net.Uri
import android.os.Bundle
import android.provider.OpenableColumns
import android.util.Base64
import android.view.KeyEvent
import android.view.WindowManager
import android.webkit.JavascriptInterface
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.Toast
import androidx.activity.OnBackPressedCallback
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AlertDialog
import androidx.appcompat.app.AppCompatActivity
import androidx.browser.customtabs.CustomTabsIntent
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.webkit.WebViewAssetLoader
import android.speech.tts.TextToSpeech
import org.json.JSONObject
import java.io.ByteArrayInputStream
import java.net.HttpURLConnection
import java.net.URL
import java.security.MessageDigest
import java.security.SecureRandom
import java.util.Locale
import kotlin.concurrent.thread

class MainActivity : AppCompatActivity() {

    private lateinit var webView: WebView
    private lateinit var assetLoader: WebViewAssetLoader
    private var filePathCallback: ValueCallback<Array<Uri>>? = null
    private var isReadingActive = false
    private var pendingCodeVerifier: String? = null
    private var pendingClientId: String? = null
    private var tts: TextToSpeech? = null

    private val filePickerLauncher = registerForActivityResult(
        ActivityResultContracts.StartActivityForResult()
    ) { result ->
        val uris = if (result.resultCode == RESULT_OK) {
            val data = result.data
            when {
                data?.clipData != null -> {
                    val count = data.clipData!!.itemCount
                    Array(count) { i -> data.clipData!!.getItemAt(i).uri }
                }
                data?.data != null -> arrayOf(data.data!!)
                else -> null
            }
        } else null
        filePathCallback?.onReceiveValue(uris)
        filePathCallback = null
    }

    private val directImportLauncher = registerForActivityResult(
        ActivityResultContracts.OpenDocument()
    ) { uri ->
        if (uri != null) {
            importUriIntoBookOrbit(uri)
        }
    }

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        WindowCompat.setDecorFitsSystemWindows(window, false)

        assetLoader = WebViewAssetLoader.Builder()
            .setDomain("appassets.androidplatform.net")
            .addPathHandler("/", WebViewAssetLoader.AssetsPathHandler(this))
            .build()

        webView = WebView(this).apply {
            settings.javaScriptEnabled = true
            settings.domStorageEnabled = true
            settings.databaseEnabled = true
            settings.allowFileAccess = false
            settings.allowContentAccess = true
            settings.mediaPlaybackRequiresUserGesture = false
            settings.mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
            settings.cacheMode = WebSettings.LOAD_DEFAULT
            addJavascriptInterface(BookOrbitBridge(), "BookOrbitAndroid")

            webViewClient = object : WebViewClient() {
                override fun shouldInterceptRequest(
                    view: WebView,
                    request: WebResourceRequest
                ): WebResourceResponse? {
                    val uri = request.url
                    if (uri.host == "appassets.androidplatform.net") {
                        val path = uri.path ?: "/"
                        // Let /api/v1/* pass through to JS window.fetch interceptor; serve static files from assets/www/
                        if (!path.startsWith("/api/")) {
                            val assetPath = if (path == "/" || !path.contains(".")) {
                                "/www/index.html"
                            } else {
                                "/www$path"
                            }
                            val mapped = uri.buildUpon().path(assetPath).build()
                            val res = assetLoader.shouldInterceptRequest(mapped)
                            if (res != null) return res
                            // SPA fallback for Vue Router paths
                            val fallback = uri.buildUpon().path("/www/index.html").build()
                            return assetLoader.shouldInterceptRequest(fallback)
                        }
                    }
                    return super.shouldInterceptRequest(view, request)
                }

                override fun shouldOverrideUrlLoading(
                    view: WebView,
                    request: WebResourceRequest
                ): Boolean {
                    val uri = request.url
                    if (uri.host == "appassets.androidplatform.net") return false
                    CustomTabsIntent.Builder().build().launchUrl(this@MainActivity, uri)
                    return true
                }
            }

            webChromeClient = object : WebChromeClient() {
                override fun onShowFileChooser(
                    webView: WebView?,
                    filePathCallback: ValueCallback<Array<Uri>>?,
                    fileChooserParams: FileChooserParams?
                ): Boolean {
                    this@MainActivity.filePathCallback?.onReceiveValue(null)
                    this@MainActivity.filePathCallback = filePathCallback
                    val intent = Intent(Intent.ACTION_OPEN_DOCUMENT).apply {
                        addCategory(Intent.CATEGORY_OPENABLE)
                        type = "*/*"
                        putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true)
                    }
                    filePickerLauncher.launch(intent)
                    return true
                }
            }
        }

        setContentView(webView)

        // Inject real Android Phone & Tablet status bar / camera cutout / nav bar insets into CSS
        ViewCompat.setOnApplyWindowInsetsListener(webView) { _, insets ->
            val bars = insets.getInsets(
                WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout()
            )
            val density = resources.displayMetrics.density
            val topDp = (bars.top / density).toInt()
            val rightDp = (bars.right / density).toInt()
            val bottomDp = (bars.bottom / density).toInt()
            val leftDp = (bars.left / density).toInt()
            webView.post {
                webView.evaluateJavascript(
                    "window.__bookorbitSetSafeInsets && window.__bookorbitSetSafeInsets($topDp, $rightDp, $bottomDp, $leftDp);",
                    null
                )
            }
            insets
        }

        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                if (webView.canGoBack()) {
                    webView.goBack()
                } else {
                    isEnabled = false
                    onBackPressedDispatcher.onBackPressed()
                }
            }
        })

        webView.loadUrl("https://appassets.androidplatform.net/")
        handleIncomingIntent(intent)
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        handleIncomingIntent(intent)
    }

    override fun dispatchKeyEvent(event: KeyEvent): Boolean {
        if (isReadingActive && event.action == KeyEvent.ACTION_DOWN) {
            when (event.keyCode) {
                KeyEvent.KEYCODE_VOLUME_UP -> {
                    webView.evaluateJavascript("window.__bookorbitVolumeKey && window.__bookorbitVolumeKey('prev');", null)
                    return true
                }
                KeyEvent.KEYCODE_VOLUME_DOWN -> {
                    webView.evaluateJavascript("window.__bookorbitVolumeKey && window.__bookorbitVolumeKey('next');", null)
                    return true
                }
            }
        }
        return super.dispatchKeyEvent(event)
    }

    private fun handleIncomingIntent(intent: Intent?) {
        if (intent == null) return
        when (intent.action) {
            "com.bookorbit.drive.ACTION_DRIVE_CONNECT" -> showDriveConnectDialog()
            "com.bookorbit.drive.ACTION_DRIVE_SYNC" -> {
                webView.postDelayed({
                    webView.evaluateJavascript("window.__bookorbitTriggerDriveSync && window.__bookorbitTriggerDriveSync();", null)
                    Toast.makeText(this, "Syncing library with Google Drive...", Toast.LENGTH_SHORT).show()
                }, 1200)
            }
            "com.bookorbit.drive.ACTION_IMPORT_BOOK" -> {
                directImportLauncher.launch(arrayOf("*/*"))
            }
            Intent.ACTION_VIEW -> {
                val uri = intent.data ?: return
                if (uri.scheme == "com.bookorbit.drive" && uri.host == "oauth2redirect") {
                    handleOAuthRedirect(uri)
                } else {
                    importUriIntoBookOrbit(uri)
                }
            }
            Intent.ACTION_SEND -> {
                @Suppress("DEPRECATION")
                val uri = intent.getParcelableExtra<Uri>(Intent.EXTRA_STREAM) ?: return
                importUriIntoBookOrbit(uri)
            }
        }
    }

    private fun importUriIntoBookOrbit(uri: Uri) {
        thread {
            try {
                val fileName = queryFileName(uri) ?: "imported_book.epub"
                val mimeType = contentResolver.getType(uri) ?: "application/octet-stream"
                val bytes = contentResolver.openInputStream(uri)?.use { it.readBytes() } ?: return@thread
                val b64 = Base64.encodeToString(bytes, Base64.NO_WRAP)
                val safeName = JSONObject.quote(fileName)
                val safeMime = JSONObject.quote(mimeType)
                runOnUiThread {
                    webView.evaluateJavascript(
                        "window.__bookorbitImportFile && window.__bookorbitImportFile($safeName, '$b64', $safeMime);",
                        null
                    )
                    Toast.makeText(this, "Imported $fileName to BookOrbit", Toast.LENGTH_SHORT).show()
                }
            } catch (e: Exception) {
                runOnUiThread {
                    Toast.makeText(this, "Import failed: ${e.message}", Toast.LENGTH_LONG).show()
                }
            }
        }
    }

    private fun queryFileName(uri: Uri): String? {
        contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use { c ->
            if (c.moveToFirst()) return c.getString(0)
        }
        return uri.lastPathSegment
    }

    private fun showDriveConnectDialog() {
        val layout = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(48, 24, 48, 12)
        }
        val clientIdInput = EditText(this).apply {
            hint = "Google OAuth Client ID (Android/Desktop)"
            setText(getSharedPreferences("drive_prefs", MODE_PRIVATE).getString("client_id", ""))
        }
        val tokenInput = EditText(this).apply {
            hint = "Or paste OAuth Access Token directly (optional)"
        }
        layout.addView(clientIdInput)
        layout.addView(tokenInput)

        AlertDialog.Builder(this)
            .setTitle("Google Drive Storage Server")
            .setMessage("Connect your Google Drive to store & sync your BookOrbit library across Phone & Tablet.")
            .setView(layout)
            .setPositiveButton("Connect") { _, _ ->
                val token = tokenInput.text.toString().trim()
                val cid = clientIdInput.text.toString().trim()
                if (cid.isNotEmpty()) {
                    getSharedPreferences("drive_prefs", MODE_PRIVATE).edit().putString("client_id", cid).apply()
                }
                if (token.isNotEmpty()) {
                    deliverTokenToWebView(token, 3600)
                } else if (cid.isNotEmpty()) {
                    launchGoogleOAuthPkce(cid)
                } else {
                    Toast.makeText(this, "Enter a Google OAuth Client ID or Access Token", Toast.LENGTH_SHORT).show()
                }
            }
            .setNegativeButton("Cancel", null)
            .show()
    }

    private fun launchGoogleOAuthPkce(clientId: String) {
        val randomBytes = ByteArray(32).also { SecureRandom().nextBytes(it) }
        val verifier = Base64.encodeToString(randomBytes, Base64.URL_SAFE or Base64.NO_WRAP or Base64.NO_PADDING)
        val digest = MessageDigest.getInstance("SHA-256").digest(verifier.toByteArray(Charsets.US_ASCII))
        val challenge = Base64.encodeToString(digest, Base64.URL_SAFE or Base64.NO_WRAP or Base64.NO_PADDING)

        pendingCodeVerifier = verifier
        pendingClientId = clientId

        val authUri = Uri.parse("https://accounts.google.com/o/oauth2/v2/auth").buildUpon()
            .appendQueryParameter("client_id", clientId)
            .appendQueryParameter("redirect_uri", "com.bookorbit.drive:/oauth2redirect")
            .appendQueryParameter("response_type", "code")
            .appendQueryParameter("scope", "https://www.googleapis.com/auth/drive.file https://www.googleapis.com/auth/userinfo.email https://www.googleapis.com/auth/userinfo.profile")
            .appendQueryParameter("code_challenge", challenge)
            .appendQueryParameter("code_challenge_method", "S256")
            .appendQueryParameter("access_type", "offline")
            .appendQueryParameter("prompt", "consent")
            .build()

        CustomTabsIntent.Builder().build().launchUrl(this, authUri)
    }

    private fun handleOAuthRedirect(uri: Uri) {
        val code = uri.getQueryParameter("code") ?: return
        val verifier = pendingCodeVerifier ?: return
        val clientId = pendingClientId ?: return

        thread {
            try {
                val conn = (URL("https://oauth2.googleapis.com/token").openConnection() as HttpURLConnection).apply {
                    requestMethod = "POST"
                    doOutput = true
                    setRequestProperty("Content-Type", "application/x-www-form-urlencoded")
                }
                val body = "client_id=${Uri.encode(clientId)}" +
                    "&code=${Uri.encode(code)}" +
                    "&code_verifier=${Uri.encode(verifier)}" +
                    "&grant_type=authorization_code" +
                    "&redirect_uri=${Uri.encode("com.bookorbit.drive:/oauth2redirect")}"
                conn.outputStream.use { it.write(body.toByteArray(Charsets.UTF_8)) }
                val responseText = conn.inputStream.bufferedReader().readText()
                val json = JSONObject(responseText)
                val accessToken = json.getString("access_token")
                val expiresIn = json.optInt("expires_in", 3600)
                val refreshToken = json.optString("refresh_token", "")
                if (refreshToken.isNotEmpty()) {
                    getSharedPreferences("drive_prefs", MODE_PRIVATE).edit()
                        .putString("refresh_token", refreshToken)
                        .putString("client_id", clientId)
                        .apply()
                }
                runOnUiThread {
                    deliverTokenToWebView(accessToken, expiresIn)
                    Toast.makeText(this, "Connected to Google Drive!", Toast.LENGTH_SHORT).show()
                }
            } catch (e: Exception) {
                runOnUiThread {
                    Toast.makeText(this, "OAuth exchange failed: ${e.message}", Toast.LENGTH_LONG).show()
                }
            }
        }
    }

    private fun deliverTokenToWebView(accessToken: String, expiresIn: Int) {
        val safeToken = JSONObject.quote(accessToken)
        webView.evaluateJavascript(
            "window.__bookorbitDriveAuthCallback && window.__bookorbitDriveAuthCallback($safeToken, $expiresIn);",
            null
        )
    }

    override fun onDestroy() {
        tts?.stop()
        tts?.shutdown()
        super.onDestroy()
    }

    inner class BookOrbitBridge {
        @JavascriptInterface
        fun startGoogleSignIn(clientId: String) {
            runOnUiThread {
                val savedCid = getSharedPreferences("drive_prefs", MODE_PRIVATE).getString("client_id", "") ?: ""
                val effectiveCid = clientId.ifBlank { savedCid }
                if (effectiveCid.isNotBlank()) {
                    launchGoogleOAuthPkce(effectiveCid)
                } else {
                    showDriveConnectDialog()
                }
            }
        }

        @JavascriptInterface
        fun refreshGoogleToken(): String? {
            val prefs = getSharedPreferences("drive_prefs", MODE_PRIVATE)
            val refreshToken = prefs.getString("refresh_token", null) ?: return null
            val clientId = prefs.getString("client_id", null) ?: return null
            return try {
                val conn = (URL("https://oauth2.googleapis.com/token").openConnection() as HttpURLConnection).apply {
                    requestMethod = "POST"
                    doOutput = true
                    setRequestProperty("Content-Type", "application/x-www-form-urlencoded")
                }
                val body = "client_id=${Uri.encode(clientId)}" +
                    "&refresh_token=${Uri.encode(refreshToken)}" +
                    "&grant_type=refresh_token"
                conn.outputStream.use { it.write(body.toByteArray(Charsets.UTF_8)) }
                val json = JSONObject(conn.inputStream.bufferedReader().readText())
                json.optString("access_token", null)
            } catch (_: Exception) {
                null
            }
        }

        @JavascriptInterface
        fun speakText(text: String, rate: Float, pitch: Float) {
            runOnUiThread {
                if (tts == null) {
                    tts = TextToSpeech(this@MainActivity) { status ->
                        if (status == TextToSpeech.SUCCESS) {
                            tts?.language = Locale.getDefault()
                            tts?.setSpeechRate(rate.coerceIn(0.5f, 2.5f))
                            tts?.setPitch(pitch.coerceIn(0.5f, 2.0f))
                            tts?.speak(text, TextToSpeech.QUEUE_FLUSH, null, "bookorbit_tts")
                        }
                    }
                } else {
                    tts?.setSpeechRate(rate.coerceIn(0.5f, 2.5f))
                    tts?.setPitch(pitch.coerceIn(0.5f, 2.0f))
                    tts?.speak(text, TextToSpeech.QUEUE_FLUSH, null, "bookorbit_tts")
                }
            }
        }

        @JavascriptInterface
        fun stopSpeaking() {
            runOnUiThread { tts?.stop() }
        }

        @JavascriptInterface
        fun openDriveSettings() {
            runOnUiThread { showDriveConnectDialog() }
        }

        @JavascriptInterface
        fun setKeepScreenOn(enabled: Boolean) {
            isReadingActive = enabled
            runOnUiThread {
                if (enabled) {
                    window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
                } else {
                    window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
                }
            }
        }

        @JavascriptInterface
        fun pickLocalBookFile() {
            runOnUiThread { directImportLauncher.launch(arrayOf("*/*")) }
        }
    }
}
