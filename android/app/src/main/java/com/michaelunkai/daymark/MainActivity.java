package com.michaelunkai.daymark;

import android.annotation.SuppressLint;
import android.app.Activity;
import android.content.pm.PackageManager;
import android.content.res.AssetManager;
import android.provider.Settings;
import android.content.Intent;
import android.graphics.Color;
import android.net.ConnectivityManager;
import android.net.Network;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import android.util.Log;
import android.util.TypedValue;
import android.webkit.ConsoleMessage;
import android.webkit.JavascriptInterface;
import android.webkit.RenderProcessGoneDetail;
import android.view.View;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;
import android.widget.TextView;

import java.io.IOException;
import java.io.InputStream;

public final class MainActivity extends Activity {
    // The screens are served from inside the app under this private name, which never
    // leaves the phone. Only data travels to the PC (see ServerAddresses).
    private static final String START_HOST = "daymark.localhost";
    private static final String START_URL = "http://daymark.localhost/";
    private static final String BUNDLED_ASSET_DIRECTORY = "daymark/";
    private static final int SURFACE_COLOR = Color.BLACK;
    private static final String NATIVE_RELEASE = "1.5.7";
    private static final String STARTUP_MARKER_PARAM = "startup";
    private static final String STARTUP_CREATED_MARKER = "daymark:android-startup-created";
    private static final String STARTUP_READY_MARKER = "daymark:android-startup-ready";
    private static final int CONTENT_READY_TIMEOUT_MS = 9000;
    private static final long CLIENT_CHECK_INTERVAL_MS = 5 * 60_000L;
    private static final long UNSENT_CHECK_MS = 10_000L;
    private static final long UNSENT_LIMIT_MS = 5 * 60_000L;
    private static final int NOTIFICATION_PERMISSION_REQUEST = 7401;
    private WebView webView;
    private ClientFiles clientFiles;
    private PairingView pairingView;
    private boolean pairing;
    private boolean started;
    private boolean touchedSinceStart;
    private long stoppedAt;
    private long lastClientCheck;
    private String launchAction = "";
    private ConnectivityManager.NetworkCallback networkCallback;
    private FrameLayout root;
    private View loadingCover;
    private TextView loadingMessage;
    private boolean destroying;
    private boolean hasVisibleDocument;
    private boolean loadingFailed;
    private int autoRetryAttempt;
    private int loadGeneration;
    private int readinessCheckGeneration = -1;
    private int timeoutGeneration = -1;
    private int rootBackPresses;
    private long lastRootBackAt;
    private boolean reminderRescheduledForActivity;
    private boolean startupCreatedEmitted;
    private boolean startupReadyEmitted;
    private final Handler mainHandler = new Handler(Looper.getMainLooper());
    // A failed load must never wait for the user: on a cold Tailscale handshake
    // (different network, phone far from the PC) the first attempt can fail
    // while the VPN is still connecting, so keep retrying until it lands.
    private final Runnable autoRetryRun = new Runnable() {
        @Override
        public void run() {
            if (destroying || !loadingFailed) return;
            autoRetryAttempt += 1;
            retryCurrentPage();
        }
    };

    @SuppressLint("SetJavaScriptEnabled")
    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        clientFiles = new ClientFiles(this);
        acceptIntent(getIntent());
        applyVantaBlackSystemBars();
        // Inspection needs USB or wireless debugging, which the user has to allow on the phone.
        WebView.setWebContentsDebuggingEnabled(
                Settings.Global.getInt(getContentResolver(), Settings.Global.ADB_ENABLED, 0) == 1);
        // USER LAW (2026-10-27): keep the reminder sync service alive so
        // reminders created on the PC alert this phone even with the app closed.
        ReminderSyncService.ensureRunning(this);

        root = new FrameLayout(this);
        root.setBackgroundColor(SURFACE_COLOR);
        loadingCover = new View(this);
        loadingCover.setBackgroundColor(SURFACE_COLOR);
        root.addView(
                loadingCover,
                new FrameLayout.LayoutParams(
                        FrameLayout.LayoutParams.MATCH_PARENT,
                        FrameLayout.LayoutParams.MATCH_PARENT));
        loadingMessage = new TextView(this);
        loadingMessage.setText("");
        loadingMessage.setTextColor(Color.WHITE);
        // sp units so the loading/offline text respects the system font scale,
        // plus padding so the message never touches screen edges on small or
        // odd-aspect displays.
        loadingMessage.setTextSize(TypedValue.COMPLEX_UNIT_SP, 17);
        loadingMessage.setLineSpacing(dp(4), 1f);
        loadingMessage.setPadding(dp(24), dp(24), dp(24), dp(24));
        loadingMessage.setGravity(android.view.Gravity.CENTER);
        loadingMessage.setOnClickListener(view -> retryCurrentPage());
        loadingCover.setOnClickListener(view -> retryCurrentPage());
        root.addView(
                loadingMessage,
                new FrameLayout.LayoutParams(
                        FrameLayout.LayoutParams.MATCH_PARENT,
                        FrameLayout.LayoutParams.MATCH_PARENT));
        loadingCover.setVisibility(View.GONE);
        loadingMessage.setVisibility(View.GONE);
        setContentView(root);
        webView = createWebView();
        root.addView(
                webView,
                0,
                new FrameLayout.LayoutParams(
                        FrameLayout.LayoutParams.MATCH_PARENT,
                        FrameLayout.LayoutParams.MATCH_PARENT));
        emitAcceptanceEvent(STARTUP_CREATED_MARKER);
        watchNetwork();
        if (ServerAddresses.syncKey(this) == null) startPairing(null);
        else loadDaymarkUrl(startUrl());
    }

    @Override
    protected void onStart() {
        super.onStart();
        started = true;
        touchedSinceStart = false;
        mainHandler.removeCallbacks(sleepWhenSent);
        if (webView != null) {
            webView.resumeTimers();
            webView.onResume();
        }
        checkForNewScreens();
    }

    @Override
    protected void onStop() {
        started = false;
        stoppedAt = SystemClock.elapsedRealtime();
        mainHandler.removeCallbacks(sleepWhenSent);
        mainHandler.postDelayed(sleepWhenSent, 2_000L);
        super.onStop();
    }

    // In the background nothing may run, except that changes made just before leaving
    // are still sent, for a few minutes at most.
    private final Runnable sleepWhenSent = new Runnable() {
        @Override
        public void run() {
            if (started || destroying || webView == null) return;
            webView.evaluateJavascript(
                    "(window.__daymark?window.__daymark.pending().length:0)",
                    count -> {
                        if (started || destroying || webView == null) return;
                        boolean unsent = count != null && !"0".equals(count) && !"null".equals(count);
                        if (unsent && SystemClock.elapsedRealtime() - stoppedAt < UNSENT_LIMIT_MS) {
                            mainHandler.postDelayed(sleepWhenSent, UNSENT_CHECK_MS);
                        } else {
                            webView.onPause();
                            webView.pauseTimers();
                        }
                    });
        }
    };

    private void watchNetwork() {
        ConnectivityManager manager = getSystemService(ConnectivityManager.class);
        if (manager == null) return;
        networkCallback = new ConnectivityManager.NetworkCallback() {
            @Override
            public void onAvailable(Network network) {
                mainHandler.post(() -> dispatchToPage("daymark:network"));
            }
        };
        manager.registerDefaultNetworkCallback(networkCallback);
    }

    private void dispatchToPage(String event) {
        if (webView != null && hasVisibleDocument && started) {
            webView.evaluateJavascript("window.dispatchEvent(new Event('" + event + "'))", null);
        }
    }

    @Override
    public boolean dispatchTouchEvent(android.view.MotionEvent event) {
        touchedSinceStart = true;
        return super.dispatchTouchEvent(event);
    }

    /** Newer screens are used at once, unless the user is already working; then from the next opening. */
    private void checkForNewScreens() {
        long now = SystemClock.elapsedRealtime();
        if (lastClientCheck != 0 && now - lastClientCheck < CLIENT_CHECK_INTERVAL_MS) return;
        lastClientCheck = now;
        new Thread(() -> {
            if (!clientFiles.update()) return;
            mainHandler.post(() -> {
                if (!destroying && ServerAddresses.syncKey(this) != null && (!touchedSinceStart || !started)) loadDaymarkUrl(startUrl());
            });
        }, "daymark-client-update").start();
    }

    private String startUrl() {
        String key = ServerAddresses.syncKey(this);
        return key == null ? START_URL : START_URL + "?sync=" + Uri.encode(key);
    }

    /** First start, or the PC no longer knows this phone. Needs no input inside the user's own Tailscale network. */
    private void startPairing(String password) {
        startPairing(password, ServerAddresses.list(this));
    }

    private void startPairing(String password, java.util.List<String> addresses) {
        if (pairing) return;
        pairing = true;
        if (pairingView != null) pairingView.setBusy(true);
        String before = ServerAddresses.syncKey(this);
        new Thread(() -> {
            Pairing.Result result = Pairing.pair(getApplicationContext(), addresses, password);
            mainHandler.post(() -> {
                pairing = false;
                if (destroying) return;
                if (result == Pairing.Result.PAIRED) {
                    hidePairing();
                    ReminderSyncService.ensureRunning(this);
                    if (!hasVisibleDocument || !ServerAddresses.syncKey(this).equals(before)) loadDaymarkUrl(startUrl());
                } else if (before == null || result != Pairing.Result.NOT_REACHABLE) {
                    showPairing(result, password != null);
                }
            });
        }, "daymark-pairing").start();
    }

    private void showPairing(Pairing.Result result, boolean tried) {
        if (pairingView == null) {
            pairingView = new PairingView(this, ServerAddresses.current(this), (address, password) -> {
                java.util.ArrayList<String> addresses = new java.util.ArrayList<>();
                String typed = ServerAddresses.clean(address);
                if (typed != null) addresses.add(typed);
                addresses.addAll(ServerAddresses.list(this));
                startPairing(password, addresses);
            });
            root.addView(pairingView, new FrameLayout.LayoutParams(
                    FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT));
        }
        pairingView.setBusy(false);
        pairingView.showResult(result, tried);
    }

    private void hidePairing() {
        if (pairingView == null) return;
        pairingView.hideKeyboard();
        root.removeView(pairingView);
        pairingView = null;
    }

    /**
     * daymark://sync/KEY?host=ADDRESS pairs with a PC (the code shown in the PC app).
     * daymark://open/add|today|inbox|upcoming|order comes from the launcher shortcuts.
     * Shared text becomes a new task.
     * @return true when the app is now paired with a different workspace
     */
    private boolean acceptIntent(Intent intent) {
        if (intent == null) return false;
        if (Intent.ACTION_SEND.equals(intent.getAction())) {
            CharSequence text = intent.getCharSequenceExtra(Intent.EXTRA_TEXT);
            if (text != null) launchAction = launchActionJson("add", text.toString(), intent.getStringExtra(Intent.EXTRA_SUBJECT));
            return false;
        }
        Uri data = intent.getData();
        if (data == null || !"daymark".equals(data.getScheme())) return false;
        if ("open".equals(data.getHost())) {
            launchAction = launchActionJson(data.getLastPathSegment(), null, null);
            return false;
        }
        String key = data.getLastPathSegment();
        if (!"sync".equals(data.getHost()) || key == null || !key.matches("[A-Za-z0-9_-]{22}")) return false;
        ServerAddresses.remember(this, data.getQueryParameters("host"));
        boolean changed = !key.equals(ServerAddresses.syncKey(this));
        ServerAddresses.preferences(this).edit().putString(ServerAddresses.SYNC_KEY_PREF, key).apply();
        return changed;
    }

    private static String launchActionJson(String action, String text, String subject) {
        try {
            return new org.json.JSONObject().put("action", action).put("text", text == null ? "" : text).put("subject", subject == null ? "" : subject).toString();
        } catch (org.json.JSONException impossible) {
            return "";
        }
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        boolean changed = acceptIntent(intent);
        if (ServerAddresses.syncKey(this) == null) return;
        hidePairing();
        if (changed || !hasVisibleDocument) loadDaymarkUrl(startUrl());
        else if (!launchAction.isEmpty()) dispatchToPage("daymark:launch-action");
    }

    @Override
    protected void onResume() {
        super.onResume();
        if (!reminderRescheduledForActivity) {
            reminderRescheduledForActivity = true;
            ReminderScheduler.reschedule(this);
        }
        dispatchToPage("daymark:network");
    }

    @Override
    public void onBackPressed() {
        if (webView == null || !hasVisibleDocument || webView.getUrl() == null) {
            // No live document to handle the back event in JS (loading/offline screen):
            // let the system back behavior apply instead of swallowing the press.
            super.onBackPressed();
            return;
        }
        webView.evaluateJavascript(
                "(function(){window.dispatchEvent(new Event('daymark:android-back'));return true;})()",
                null);
    }

    @Override
    protected void onDestroy() {
        destroying = true;
        mainHandler.removeCallbacksAndMessages(null);
        if (networkCallback != null) {
            ConnectivityManager manager = getSystemService(ConnectivityManager.class);
            if (manager != null) manager.unregisterNetworkCallback(networkCallback);
        }
        if (webView != null) {
            webView.stopLoading();
            webView.destroy();
        }
        super.onDestroy();
    }

    @SuppressLint("SetJavaScriptEnabled")
    private WebView createWebView() {
        WebView nextWebView = new WebView(this);
        nextWebView.setBackgroundColor(SURFACE_COLOR);
        nextWebView.addJavascriptInterface(new ThemeBridge(), "DaymarkAndroid");
        nextWebView.setWebViewClient(new DaymarkWebViewClient());
        nextWebView.setWebChromeClient(new DaymarkChromeClient());

        WebSettings settings = nextWebView.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setDatabaseEnabled(true);
        settings.setBuiltInZoomControls(false);
        settings.setDisplayZoomControls(false);
        settings.setSupportZoom(false);
        settings.setLoadWithOverviewMode(false);
        settings.setUseWideViewPort(false);
        settings.setMediaPlaybackRequiresUserGesture(true);
        settings.setCacheMode(WebSettings.LOAD_DEFAULT);
        // Pin text zoom to the system font scale so the user's font-size
        // preference scales every rendered tab on all WebView versions,
        // including older devices where the default can drift.
        settings.setTextZoom(Math.round(100f * Math.max(1f,
                getResources().getConfiguration().fontScale)));
        return nextWebView;
    }

    private void loadDaymarkUrl(String url) {
        hasVisibleDocument = false;
        loadingFailed = false;
        loadGeneration += 1;
        showLoading();
        if (webView != null) {
            scheduleContentTimeout(webView, loadGeneration);
            webView.loadUrl(withLaunchMarker(url));
        }
    }

    private void showLoading() {
        if (loadingMessage != null) loadingMessage.setClickable(false);
        if (loadingCover != null) {
            loadingCover.setClickable(false);
            loadingCover.setVisibility(View.GONE);
        }
        if (loadingMessage != null) loadingMessage.setVisibility(View.GONE);
    }

    private void showOffline() {
        if (loadingMessage != null) {
            loadingMessage.setText("Daymark could not start.\nTap to try again.");
            loadingMessage.setClickable(true);
        }
        if (loadingCover != null) loadingCover.setClickable(true);
        if (loadingCover != null) loadingCover.setVisibility(View.VISIBLE);
        if (loadingMessage != null) loadingMessage.setVisibility(View.VISIBLE);
        scheduleAutoRetry();
    }

    private void scheduleAutoRetry() {
        mainHandler.removeCallbacks(autoRetryRun);
        long delay = Math.min(3_000L * (autoRetryAttempt + 1), 10_000L);
        mainHandler.postDelayed(autoRetryRun, delay);
    }

    private void hideLoading() {
        mainHandler.removeCallbacks(autoRetryRun);
        autoRetryAttempt = 0;
        if (loadingCover != null) loadingCover.setVisibility(View.GONE);
        if (loadingMessage != null) loadingMessage.setVisibility(View.GONE);
    }

    private void retryCurrentPage() {
        loadDaymarkUrl(startUrl());
    }

    private String withLaunchMarker(String url) {
        return Uri.parse(url)
                .buildUpon()
                .appendQueryParameter("native", NATIVE_RELEASE)
                .appendQueryParameter(STARTUP_MARKER_PARAM, STARTUP_CREATED_MARKER)
                .build()
                .toString();
    }

    private void verifyAppRendered(WebView view, int generation) {
        if (destroying || view != webView || generation != loadGeneration || loadingFailed) {
            return;
        }
        view.evaluateJavascript(
                "(function(){var root=document.getElementById('root');"
                        + "if(!root)return false;"
                        + "return root.getAttribute('data-daymark-ready')==='true';})()",
                value -> {
                    if (destroying || view != webView || generation != loadGeneration || loadingFailed) {
                        return;
                    }
                    if ("true".equals(value)) {
                        markAppReady();
                    } else {
                        mainHandler.postDelayed(
                                () -> verifyAppRendered(view, generation),
                                250);
                    }
                });
    }

    private void scheduleAppReadinessCheck(WebView view) {
        int generation = loadGeneration;
        if (readinessCheckGeneration == generation) {
            return;
        }
        readinessCheckGeneration = generation;
        verifyAppRendered(view, generation);
    }

    private void scheduleContentTimeout(WebView view, int generation) {
        if (timeoutGeneration == generation) {
            return;
        }
        timeoutGeneration = generation;
        mainHandler.postDelayed(() -> {
            if (!destroying
                    && view == webView
                    && generation == loadGeneration
                    && !hasVisibleDocument
                    && !loadingFailed) {
                if (clientFiles.discard()) {
                    loadDaymarkUrl(startUrl());
                    return;
                }
                loadingFailed = true;
                showOffline();
            }
        }, CONTENT_READY_TIMEOUT_MS);
    }

    private void markAppReady() {
        if (destroying || loadingFailed) {
            return;
        }
        hasVisibleDocument = true;
        hideLoading();
        emitAcceptanceEvent(STARTUP_READY_MARKER);
        if (!launchAction.isEmpty()) dispatchToPage("daymark:launch-action");
    }

    private void emitAcceptanceEvent(String event) {
        if (STARTUP_CREATED_MARKER.equals(event)) {
            if (startupCreatedEmitted) return;
            startupCreatedEmitted = true;
        } else if (STARTUP_READY_MARKER.equals(event)) {
            if (startupReadyEmitted) return;
            startupReadyEmitted = true;
        }
        Log.i("DaymarkAcceptance", event);
        if (webView != null && hasVisibleDocument) {
            webView.evaluateJavascript(
                    "window.dispatchEvent(new Event('" + event + "'));",
                    null);
        }
    }

    private void recoverWebView(WebView failedWebView) {
        if (destroying || failedWebView != webView || root == null) {
            return;
        }

        showLoading();
        root.removeView(failedWebView);
        failedWebView.stopLoading();
        failedWebView.destroy();

        webView = createWebView();
        root.addView(
                webView,
                0,
                new FrameLayout.LayoutParams(
                        FrameLayout.LayoutParams.MATCH_PARENT,
                        FrameLayout.LayoutParams.MATCH_PARENT));
        loadDaymarkUrl(startUrl());
    }

    private void handleBackResult(boolean atRoot) {
        if (!atRoot) {
            rootBackPresses = 0;
            return;
        }
        long now = System.currentTimeMillis();
        if (now - lastRootBackAt > 2200) rootBackPresses = 0;
        lastRootBackAt = now;
        rootBackPresses += 1;
        if (rootBackPresses >= 2) {
            rootBackPresses = 0;
            super.onBackPressed();
        }
    }

    private void applyVantaBlackSystemBars() {
        getWindow().setStatusBarColor(Color.BLACK);
        getWindow().setNavigationBarColor(Color.BLACK);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            getWindow().setStatusBarContrastEnforced(false);
            getWindow().setNavigationBarContrastEnforced(false);
        }
        getWindow().getDecorView().setSystemUiVisibility(0);
    }

    private int dp(int value) {
        return Math.round(TypedValue.applyDimension(
                TypedValue.COMPLEX_UNIT_DIP, value, getResources().getDisplayMetrics()));
    }

    private WebResourceResponse bundledDaymarkResponse(WebResourceRequest request) {
        if (request == null || request.getUrl() == null
                || !START_HOST.equalsIgnoreCase(request.getUrl().getHost())) {
            return null;
        }

        String path = request.getUrl().getPath();
        if (path == null || path.isEmpty() || "/".equals(path)) {
            path = "index.html";
        } else {
            path = path.substring(1);
        }

        if (path.contains("..")) {
            return null;
        }

        try {
            return assetResponse(path);
        } catch (IOException missing) {
            if (!request.isForMainFrame()) return notFound();
            try {
                return assetResponse("index.html");
            } catch (IOException error) {
                Log.e("DaymarkWeb", "The built-in screens are missing.", error);
                return notFound();
            }
        }
    }

    private static WebResourceResponse notFound() {
        return new WebResourceResponse("text/plain", "UTF-8", 404, "Not Found", new java.util.HashMap<>(),
                new java.io.ByteArrayInputStream(new byte[0]));
    }

    private WebResourceResponse assetResponse(String path) throws IOException {
        InputStream stream = clientFiles.open(path);
        if (stream == null) stream = getAssets().open(
                BUNDLED_ASSET_DIRECTORY + path,
                AssetManager.ACCESS_STREAMING);
        String mimeType = mimeTypeForAsset(path);
        String encoding = isTextAsset(path) ? "UTF-8" : null;
        return new WebResourceResponse(mimeType, encoding, stream);
    }

    private String mimeTypeForAsset(String path) {
        if (path.endsWith(".html")) return "text/html";
        if (path.endsWith(".css")) return "text/css";
        if (path.endsWith(".js") || path.endsWith(".mjs")) return "application/javascript";
        if (path.endsWith(".json")) return "application/json";
        if (path.endsWith(".svg")) return "image/svg+xml";
        if (path.endsWith(".png")) return "image/png";
        if (path.endsWith(".jpg") || path.endsWith(".jpeg")) return "image/jpeg";
        if (path.endsWith(".webp")) return "image/webp";
        if (path.endsWith(".woff2")) return "font/woff2";
        if (path.endsWith(".woff")) return "font/woff";
        return "application/octet-stream";
    }

    private boolean isTextAsset(String path) {
        return path.endsWith(".html")
                || path.endsWith(".css")
                || path.endsWith(".js")
                || path.endsWith(".mjs")
                || path.endsWith(".json")
                || path.endsWith(".svg")
                || path.endsWith(".txt");
    }

    private final class DaymarkWebViewClient extends WebViewClient {
        @Override
        public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
            return false;
        }

        @Override
        public WebResourceResponse shouldInterceptRequest(
                WebView view,
                WebResourceRequest request) {
            WebResourceResponse bundledResponse = bundledDaymarkResponse(request);
            return bundledResponse == null
                    ? super.shouldInterceptRequest(view, request)
                    : bundledResponse;
        }

        @Override
        public void onPageFinished(WebView view, String url) {
            if (view == webView && !loadingFailed) {
                scheduleAppReadinessCheck(view);
            }
        }

        @Override
        public void onPageCommitVisible(WebView view, String url) {
            if (view == webView && !loadingFailed) {
                scheduleAppReadinessCheck(view);
            }
        }

        @Override
        public boolean onRenderProcessGone(
                WebView view,
                RenderProcessGoneDetail detail) {
            recoverWebView(view);
            return true;
        }

        @Override
        public void onReceivedError(
                WebView view,
                WebResourceRequest request,
                WebResourceError error) {
            if (view != webView || !request.isForMainFrame()) {
                return;
            }
            if (hasVisibleDocument) {
                hideLoading();
                return;
            }
            loadingFailed = true;
            showOffline();
        }
    }

    private static final class DaymarkChromeClient extends WebChromeClient {
        @Override
        public boolean onConsoleMessage(ConsoleMessage message) {
            if (message.messageLevel() == ConsoleMessage.MessageLevel.ERROR) {
                Log.e(
                        "DaymarkWeb",
                        "Web error at line " + message.lineNumber() + ": " + message.message());
            }
            return super.onConsoleMessage(message);
        }
    }

    private final class ThemeBridge {
        @JavascriptInterface
        public void setTheme(String ignoredTheme) {
            runOnUiThread(() -> {
                applyVantaBlackSystemBars();
            });
        }

        /** The PC's addresses, best first. */
        @JavascriptInterface
        public String getServerAddresses() {
            return new org.json.JSONArray(ServerAddresses.list(MainActivity.this)).toString();
        }

        /** The PC refused this phone's key, for example after moving to a new PC. */
        @JavascriptInterface
        public void requestPairing() {
            runOnUiThread(() -> startPairing(null));
        }

        /** What a shortcut or a share asked for. Handed out once. */
        @JavascriptInterface
        public String takeLaunchAction() {
            String action = launchAction;
            launchAction = "";
            return action;
        }

        @JavascriptInterface
        public void confirmTouch() {
            runOnUiThread(() -> {
                if (webView != null) webView.performHapticFeedback(android.view.HapticFeedbackConstants.VIRTUAL_KEY);
            });
        }

        @JavascriptInterface
        public void onAppReady() {
            runOnUiThread(() -> markAppReady());
        }

        @JavascriptInterface
        public void onAppError() {
            runOnUiThread(() -> {
                if (!destroying) {
                    loadingFailed = true;
                    showOffline();
                }
            });
        }

        @JavascriptInterface
        public void onBackHandled(boolean atRoot) {
            runOnUiThread(() -> handleBackResult(atRoot));
        }

        @JavascriptInterface
        public String syncReminders(String schedules) {
            return ReminderScheduler.replace(MainActivity.this, schedules);
        }

        @JavascriptInterface
        public String getNotificationStatus() {
            return ReminderScheduler.status(MainActivity.this);
        }

        @JavascriptInterface
        public void requestNotificationPermission() {
            runOnUiThread(() -> {
                if (Build.VERSION.SDK_INT >= 33
                        && checkSelfPermission(android.Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
                    requestPermissions(new String[]{android.Manifest.permission.POST_NOTIFICATIONS}, NOTIFICATION_PERMISSION_REQUEST);
                }
            });
        }

        @JavascriptInterface
        public void openExactAlarmSettings() {
            runOnUiThread(() -> {
                if (Build.VERSION.SDK_INT >= 31) {
                    Intent intent = new Intent(Settings.ACTION_REQUEST_SCHEDULE_EXACT_ALARM)
                            .setData(Uri.parse("package:" + getPackageName()));
                    startActivity(intent);
                }
            });
        }

        @JavascriptInterface
        public void openReminderNotificationSettings() {
            runOnUiThread(() -> {
                Intent intent = new Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS)
                        .putExtra(Settings.EXTRA_APP_PACKAGE, getPackageName());
                startActivity(intent);
            });
        }

        @JavascriptInterface
        public void testReminderSound(String sound) {
            runOnUiThread(() -> ReminderAlarmReceiver.postTest(MainActivity.this, sound));
        }
    }
}
