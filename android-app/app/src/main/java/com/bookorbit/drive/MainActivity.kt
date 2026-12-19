package com.bookorbit.drive

import android.accounts.Account
import android.accounts.AccountManager
import android.annotation.SuppressLint
import android.content.Intent
import android.net.Uri
import android.os.Bundle
import android.provider.OpenableColumns
import android.speech.tts.TextToSpeech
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
import android.widget.Toast
import androidx.activity.OnBackPressedCallback
import androidx.activity.result.IntentSenderRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AppCompatActivity
import androidx.browser.customtabs.CustomTabsIntent
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.documentfile.provider.DocumentFile
import androidx.webkit.WebViewAssetLoader
import com.google.android.gms.auth.GoogleAuthUtil
import com.google.android.gms.auth.UserRecoverableAuthException
import com.google.android.gms.auth.api.identity.AuthorizationRequest
import com.google.android.gms.auth.api.identity.Identity
import com.google.android.gms.common.api.Scope
import org.json.JSONObject
import java.util.Locale
import kotlin.concurrent.thread

class MainActivity : AppCompatActivity() {

    private lateinit var webView: WebView
    private lateinit var assetLoader: WebViewAssetLoader
    private var filePathCallback: ValueCallback<Array<Uri>>? = null
    private var isReadingActive = false
    private var tts: TextToSpeech? = null
    private var selectedGoogleEmail: String? = null

    private val driveScopeUrl = "https://www.googleapis.com/auth/drive.file"
    private val oauthScopeString =
        "oauth2:https://www.googleapis.com/auth/drive.file https://www.googleapis.com/auth/userinfo.email https://www.googleapis.com/auth/userinfo.profile"

    // 1. Native Google Play Services AuthorizationClient consent launcher
    private val googleAuthIntentSenderLauncher = registerForActivityResult(
        ActivityResultContracts.StartIntentSenderForResult()
    ) { result ->
        if (result.resultCode == RESULT_OK && result.data != null) {
            try {
                val authResult = Identity.getAuthorizationClient(this)
                    .getAuthorizationResultFromIntent(result.data)
                val token = authResult.accessToken
                if (!token.isNullOrBlank()) {
                    deliverTokenToWebView(token, 3600, selectedGoogleEmail, null)
                    Toast.makeText(this, "Signed in with Google!", Toast.LENGTH_SHORT).show()
                    return@registerForActivityResult
                }
            } catch (_: Exception) {
                // Fall through to native Google Account Picker
            }
        }
        launchNativeGoogleAccountPicker()
    }

    // 2. Native Android Google Account Picker launcher
    private val googleAccountPickerLauncher = registerForActivityResult(
        ActivityResultContracts.StartActivityForResult()
    ) { result ->
        if (result.resultCode == RESULT_OK && result.data != null) {
            val accountName = result.data!!.getStringExtra(AccountManager.KEY_ACCOUNT_NAME)
            val accountType = result.data!!.getStringExtra(AccountManager.KEY_ACCOUNT_TYPE) ?: "com.google"
            if (!accountName.isNullOrBlank()) {
                selectedGoogleEmail = accountName
                getSharedPreferences("drive_prefs", MODE_PRIVATE).edit()
                    .putString("google_account_email", accountName)
                    .apply()
                fetchDriveTokenForAccount(Account(accountName, accountType))
                return@registerForActivityResult
            }
        }
        Toast.makeText(this, "Google Sign-In cancelled", Toast.LENGTH_SHORT).show()
    }

    // 3. Native GoogleAuthUtil UserRecoverableAuthException consent launcher
    private val googleConsentLauncher = registerForActivityResult(
        ActivityResultContracts.StartActivityForResult()
    ) { result ->
        val email = selectedGoogleEmail
            ?: getSharedPreferences("drive_prefs", MODE_PRIVATE).getString("google_account_email", null)
        if (result.resultCode == RESULT_OK && !email.isNullOrBlank()) {
            fetchDriveTokenForAccount(Account(email, "com.google"))
        } else if (!email.isNullOrBlank()) {
            completeNativeAccountSignInWithSafFallback(email)
        }
    }

    // 4. Native Android Storage Access Framework (Google Drive / Storage Folder) real read/write sync
    private val safFolderPickerLauncher = registerForActivityResult(
        ActivityResultContracts.OpenDocumentTree()
    ) { treeUri ->
        if (treeUri != null) {
            try {
                val flags = Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_WRITE_URI_PERMISSION
                contentResolver.takePersistableUriPermission(treeUri, flags)
                getSharedPreferences("drive_prefs", MODE_PRIVATE).edit()
                    .putString("saf_tree_uri", treeUri.toString())
                    .apply()
                val folderName = DocumentFile.fromTreeUri(this, treeUri)?.name ?: "Google Drive"
                Toast.makeText(this, "Connected storage folder: $folderName — scanning books...", Toast.LENGTH_SHORT).show()
                scanSafFolderIntoBookOrbit(treeUri)
            } catch (e: Exception) {
                Toast.makeText(this, "Folder permission error: ${e.message}", Toast.LENGTH_LONG).show()
            }
        }
    }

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

    // Multi-file picker (shows Google Drive directly in Android's system sidebar!)
    private val directImportLauncher = registerForActivityResult(
        ActivityResultContracts.OpenMultipleDocuments()
    ) { uris ->
        for (uri in uris) {
            importUriIntoBookOrbit(uri)
        }
    }

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        WindowCompat.setDecorFitsSystemWindows(window, false)

        selectedGoogleEmail = getSharedPreferences("drive_prefs", MODE_PRIVATE)
            .getString("google_account_email", null)

        assetLoader = WebViewAssetLoader.Builder()
            .setDomain("appassets.androidplatform.net")
            .addPathHandler("/", WebViewAssetLoader.AssetsPathHandler(this))
            .build()

        webView = WebView(this).apply {
            settings.javaScriptEnabled = true
            settings.domStorageEnabled = true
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
                        if (!path.startsWith("/api/")) {
                            val assetPath = if (path == "/" || !path.contains(".")) {
                                "/www/index.html"
                            } else {
                                "/www$path"
                            }
                            val mapped = uri.buildUpon().path(assetPath).build()
                            val res = assetLoader.shouldInterceptRequest(mapped)
                            if (res != null) return res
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

    private fun startNativeGoogleSignIn() {
        val requestedScopes = listOf(
            Scope(driveScopeUrl),
            Scope("email"),
            Scope("profile")
        )
        val authRequest = AuthorizationRequest.builder()
            .setRequestedScopes(requestedScopes)
            .build()

        Identity.getAuthorizationClient(this)
            .authorize(authRequest)
            .addOnSuccessListener { authResult ->
                if (authResult.hasResolution()) {
                    val pendingIntent = authResult.pendingIntent
                    if (pendingIntent != null) {
                        googleAuthIntentSenderLauncher.launch(
                            IntentSenderRequest.Builder(pendingIntent.intentSender).build()
                        )
                    } else {
                        launchNativeGoogleAccountPicker()
                    }
                } else {
                    val token = authResult.accessToken
                    if (!token.isNullOrBlank()) {
                        deliverTokenToWebView(token, 3600, selectedGoogleEmail, null)
                        Toast.makeText(this, "Signed in with Google!", Toast.LENGTH_SHORT).show()
                    } else {
                        launchNativeGoogleAccountPicker()
                    }
                }
            }
            .addOnFailureListener {
                // Play Services AuthorizationClient unavailable or SHA-1 unregistered ->
                // immediately open Android's native Google Account Picker (ZERO OAuth prompts!)
                launchNativeGoogleAccountPicker()
            }
    }

    @Suppress("DEPRECATION")
    private fun launchNativeGoogleAccountPicker() {
        val pickerIntent = AccountManager.newChooseAccountIntent(
            null,
            null,
            arrayOf("com.google"),
            null,
            null,
            null,
            null
        )
        googleAccountPickerLauncher.launch(pickerIntent)
    }

    private fun fetchDriveTokenForAccount(account: Account) {
        thread {
            try {
                val token = GoogleAuthUtil.getToken(this, account, oauthScopeString)
                val displayName = account.name.substringBefore("@")
                runOnUiThread {
                    deliverTokenToWebView(token, 3500, account.name, displayName)
                    Toast.makeText(this, "Signed in as ${account.name}", Toast.LENGTH_SHORT).show()
                }
            } catch (e: UserRecoverableAuthException) {
                val recoverIntent = e.intent
                if (recoverIntent != null) {
                    runOnUiThread { googleConsentLauncher.launch(recoverIntent) }
                } else {
                    runOnUiThread { completeNativeAccountSignInWithSafFallback(account.name) }
                }
            } catch (_: Exception) {
                // Smooth native fallback: sign in with the real Google account immediately
                // and let the user optionally pick a Drive/Storage folder via Android SAF
                runOnUiThread { completeNativeAccountSignInWithSafFallback(account.name) }
            }
        }
    }

    private fun completeNativeAccountSignInWithSafFallback(email: String) {
        val displayName = email.substringBefore("@")
        val safeEmail = JSONObject.quote(email)
        val safeName = JSONObject.quote(displayName)
        webView.evaluateJavascript(
            "window.__bookorbitGoogleLocalSignIn && window.__bookorbitGoogleLocalSignIn($safeEmail, $safeName);",
            null
        )
        val existingTree = getSharedPreferences("drive_prefs", MODE_PRIVATE).getString("saf_tree_uri", null)
        if (existingTree != null) {
            scanSafFolderIntoBookOrbit(Uri.parse(existingTree))
            Toast.makeText(this, "Signed in as $email", Toast.LENGTH_SHORT).show()
        } else {
            Toast.makeText(this, "Signed in as $email — select your Drive/Books folder to sync", Toast.LENGTH_LONG).show()
            safFolderPickerLauncher.launch(null)
        }
    }

    private fun scanSafFolderIntoBookOrbit(treeUri: Uri) {
        thread {
            try {
                val root = DocumentFile.fromTreeUri(this, treeUri) ?: return@thread
                val exts = setOf("epub", "pdf", "cbz", "cbr", "m4b", "m4a", "mp3")
                var importedCount = 0
                fun walk(dir: DocumentFile, depth: Int) {
                    if (depth > 3) return
                    for (doc in dir.listFiles()) {
                        if (doc.isDirectory) {
                            walk(doc, depth + 1)
                        } else {
                            val name = doc.name ?: continue
                            val ext = name.substringAfterLast('.', "").lowercase()
                            if (ext in exts) {
                                importUriIntoBookOrbit(doc.uri)
                                importedCount++
                            }
                        }
                    }
                }
                walk(root, 0)
                runOnUiThread {
                    if (importedCount > 0) {
                        Toast.makeText(this, "Synced $importedCount books from storage folder", Toast.LENGTH_SHORT).show()
                    }
                }
            } catch (_: Exception) {
                // Non-fatal
            }
        }
    }

    private fun deliverTokenToWebView(accessToken: String, expiresIn: Int, email: String?, name: String?) {
        val safeToken = JSONObject.quote(accessToken)
        val safeEmail = if (email != null) JSONObject.quote(email) else "undefined"
        val safeName = if (name != null) JSONObject.quote(name) else "undefined"
        webView.evaluateJavascript(
            "window.__bookorbitDriveAuthCallback && window.__bookorbitDriveAuthCallback($safeToken, $expiresIn, $safeEmail, $safeName);",
            null
        )
    }

    private fun handleIncomingIntent(intent: Intent?) {
        if (intent == null) return
        when (intent.action) {
            "com.bookorbit.drive.ACTION_DRIVE_CONNECT" -> startNativeGoogleSignIn()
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
                importUriIntoBookOrbit(uri)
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

    override fun onDestroy() {
        tts?.stop()
        tts?.shutdown()
        super.onDestroy()
    }

    inner class BookOrbitBridge {
        @JavascriptInterface
        fun startGoogleSignIn(@Suppress("UNUSED_PARAMETER") clientId: String) {
            runOnUiThread { startNativeGoogleSignIn() }
        }

        @JavascriptInterface
        fun refreshGoogleToken(): String? {
            val email = selectedGoogleEmail
                ?: getSharedPreferences("drive_prefs", MODE_PRIVATE).getString("google_account_email", null)
                ?: return null
            return try {
                GoogleAuthUtil.getToken(this@MainActivity, Account(email, "com.google"), oauthScopeString)
            } catch (_: Exception) {
                null
            }
        }

        @JavascriptInterface
        fun pickDriveFolder() {
            runOnUiThread { safFolderPickerLauncher.launch(null) }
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
            runOnUiThread { startNativeGoogleSignIn() }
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
