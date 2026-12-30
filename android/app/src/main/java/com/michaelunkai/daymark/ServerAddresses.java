package com.michaelunkai.daymark;

import android.content.Context;
import android.content.SharedPreferences;
import android.net.Uri;

import org.json.JSONArray;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.ArrayList;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Set;

/**
 * Where the user's PC can be reached: over Tailscale from anywhere, and over the
 * home network. The PC reports its current addresses with every reminder feed,
 * so a changed address repairs itself.
 */
final class ServerAddresses {
    static final String PREFS = "daymark";
    static final String SYNC_KEY_PREF = "sync_key";
    private static final String LIST_PREF = "server_addresses";
    private static final int LIMIT = 6;
    private static volatile String working;

    private ServerAddresses() {}

    static SharedPreferences preferences(Context context) {
        return context.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }

    static String syncKey(Context context) {
        String key = preferences(context).getString(SYNC_KEY_PREF, "");
        return key != null && key.matches("[A-Za-z0-9_-]{22}") ? key : null;
    }

    /** Best address first. */
    static synchronized List<String> list(Context context) {
        Set<String> all = new LinkedHashSet<>();
        if (working != null) all.add(working);
        try {
            JSONArray saved = new JSONArray(preferences(context).getString(LIST_PREF, "[]"));
            for (int index = 0; index < saved.length(); index += 1) {
                String address = clean(saved.optString(index));
                if (address != null) all.add(address);
            }
        } catch (Exception unreadable) {
            // Start again from the built-in address.
        }
        String builtIn = clean(context.getString(R.string.default_server));
        if (all.isEmpty() && builtIn != null) all.add(builtIn);
        return new ArrayList<>(all);
    }

    /** Put these addresses first and keep the older ones behind them. */
    static synchronized void remember(Context context, List<String> addresses) {
        Set<String> all = new LinkedHashSet<>();
        for (String address : addresses) {
            String clean = clean(address);
            if (clean != null) all.add(clean);
        }
        if (all.isEmpty()) return;
        all.addAll(list(context));
        JSONArray saved = new JSONArray();
        for (String address : all) if (saved.length() < LIMIT) saved.put(address);
        String next = saved.toString();
        SharedPreferences preferences = preferences(context);
        if (!next.equals(preferences.getString(LIST_PREF, ""))) preferences.edit().putString(LIST_PREF, next).apply();
    }

    static void markWorking(String address) {
        working = address;
    }

    /** The address that answered last. Blocking callers may use it without a context. */
    static String current(Context context) {
        return list(context).get(0);
    }

    /** Accepts "192.168.1.5", "daymark-pc:18780" or a full http(s) address. */
    static String clean(String value) {
        if (value == null) return null;
        String text = value.trim();
        if (text.isEmpty()) return null;
        if (!text.contains("://")) text = "http://" + text;
        Uri uri = Uri.parse(text);
        String host = uri.getHost();
        if (host == null || host.isEmpty() || !host.matches("[A-Za-z0-9.:_\\[\\]-]+")) return null;
        if (!"http".equals(uri.getScheme()) && !"https".equals(uri.getScheme())) return null;
        int port = uri.getPort();
        if (port < 0 && "http".equals(uri.getScheme())) port = 18780;
        return uri.getScheme() + "://" + host + (port < 0 ? "" : ":" + port);
    }

    static HttpURLConnection open(String address, String path, int connectMs, int readMs) throws IOException {
        HttpURLConnection connection = (HttpURLConnection) new URL(address + path).openConnection();
        connection.setConnectTimeout(connectMs);
        connection.setReadTimeout(readMs);
        connection.setUseCaches(false);
        connection.setInstanceFollowRedirects(false);
        connection.setRequestProperty("Accept", "application/json");
        return connection;
    }

    static byte[] read(InputStream stream, int limit) throws IOException {
        try (InputStream input = stream; ByteArrayOutputStream buffer = new ByteArrayOutputStream()) {
            byte[] chunk = new byte[16_384];
            for (int count = input.read(chunk); count >= 0; count = input.read(chunk)) {
                buffer.write(chunk, 0, count);
                if (buffer.size() > limit) throw new IOException("The answer is too large.");
            }
            return buffer.toByteArray();
        }
    }
}
