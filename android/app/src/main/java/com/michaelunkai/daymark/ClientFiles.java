package com.michaelunkai.daymark;

import android.content.Context;
import android.content.SharedPreferences;
import android.util.Log;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;

/**
 * The app's screens. They ship inside the APK, so the app opens at once and
 * without a connection. When the PC has a newer version it is downloaded in the
 * background, checked file by file, and used from the next opening.
 */
final class ClientFiles {
    private static final String TAG = "DaymarkWeb";
    private static final String ID_PREF = "client_id";
    private static final String APK_PREF = "client_apk";
    private static final String BROKEN_PREF = "client_broken";
    private static final int FILE_LIMIT = 8_000_000;

    private final Context context;
    private final SharedPreferences preferences;

    ClientFiles(Context context) {
        this.context = context.getApplicationContext();
        preferences = ServerAddresses.preferences(context);
        // A new APK brings its own, newer screens.
        int apk = BuildConfig.VERSION_CODE;
        if (preferences.getInt(APK_PREF, 0) != apk) {
            delete(folder());
            preferences.edit().remove(ID_PREF).remove(BROKEN_PREF).putInt(APK_PREF, apk).apply();
        }
    }

    private File folder() {
        return new File(context.getFilesDir(), "client");
    }

    /** A downloaded file, or null when the APK's own copy has to be used. */
    InputStream open(String path) {
        String id = preferences.getString(ID_PREF, null);
        if (id == null) return null;
        File file = new File(new File(folder(), id), path);
        try {
            return file.isFile() && file.getCanonicalPath().startsWith(folder().getCanonicalPath()) ? new FileInputStream(file) : null;
        } catch (IOException unreadable) {
            return null;
        }
    }

    /** The downloaded screens did not start: go back to the ones in the APK. */
    boolean discard() {
        String id = preferences.getString(ID_PREF, null);
        if (id == null) return false;
        Log.w(TAG, "Downloaded screens did not start; using the built-in ones.");
        preferences.edit().remove(ID_PREF).putString(BROKEN_PREF, id).apply();
        delete(folder());
        return true;
    }

    /** Blocking. @return true when a newer version is ready for the next opening. */
    boolean update() {
        for (String address : ServerAddresses.list(context)) {
            HttpURLConnection connection = null;
            try {
                connection = ServerAddresses.open(address, "/api/client", 4_000, 15_000);
                if (connection.getResponseCode() != 200) continue;
                JSONObject manifest = new JSONObject(new String(ServerAddresses.read(connection.getInputStream(), 500_000), StandardCharsets.UTF_8));
                String id = manifest.optString("id");
                if (!id.matches("[0-9a-f]{16,64}")) continue;
                if (id.equals(preferences.getString(ID_PREF, null)) || id.equals(preferences.getString(BROKEN_PREF, null))) return false;
                if (id.equals(sha256(context.getAssets().open("daymark/index.html")))) {
                    // The PC serves exactly what this APK contains.
                    if (preferences.contains(ID_PREF)) preferences.edit().remove(ID_PREF).apply();
                    return false;
                }
                File target = new File(folder(), id);
                JSONArray files = manifest.getJSONArray("files");
                for (int index = 0; index < files.length(); index += 1) {
                    JSONObject entry = files.getJSONObject(index);
                    download(address, entry.getString("path"), entry.getString("sha256"), target);
                }
                preferences.edit().putString(ID_PREF, id).apply();
                File[] older = folder().listFiles();
                if (older != null) for (File file : older) if (!file.getName().equals(id)) delete(file);
                return true;
            } catch (Exception failure) {
                Log.i(TAG, "Screens not updated from " + address + ": " + failure.getMessage());
            } finally {
                if (connection != null) connection.disconnect();
            }
        }
        return false;
    }

    private void download(String address, String path, String expected, File target) throws Exception {
        if (path.contains("..") || path.startsWith("/") || path.contains("\\")) throw new IOException("Unexpected file name.");
        File file = new File(target, path);
        if (file.isFile() && expected.equals(sha256(new FileInputStream(file)))) return;
        try (InputStream builtIn = context.getAssets().open("daymark/" + path)) {
            if (expected.equals(sha256(builtIn))) return;
        } catch (IOException notInApk) {
            // It has to be downloaded.
        }
        HttpURLConnection connection = ServerAddresses.open(address, "/" + path, 5_000, 30_000);
        try {
            if (connection.getResponseCode() != 200) throw new IOException("HTTP " + connection.getResponseCode() + " for " + path);
            byte[] bytes = ServerAddresses.read(connection.getInputStream(), FILE_LIMIT);
            if (!expected.equals(hex(MessageDigest.getInstance("SHA-256").digest(bytes)))) throw new IOException("Damaged download: " + path);
            File parent = file.getParentFile();
            if (parent != null && !parent.isDirectory() && !parent.mkdirs()) throw new IOException("No room for " + path);
            File partial = new File(file.getPath() + ".part");
            try (FileOutputStream output = new FileOutputStream(partial)) {
                output.write(bytes);
                output.getFD().sync();
            }
            if (!partial.renameTo(file)) throw new IOException("Could not store " + path);
        } finally {
            connection.disconnect();
        }
    }

    private static String sha256(InputStream stream) throws Exception {
        try (InputStream input = stream) {
            MessageDigest digest = MessageDigest.getInstance("SHA-256");
            byte[] chunk = new byte[16_384];
            for (int count = input.read(chunk); count >= 0; count = input.read(chunk)) digest.update(chunk, 0, count);
            return hex(digest.digest());
        }
    }

    private static String hex(byte[] bytes) {
        StringBuilder text = new StringBuilder(bytes.length * 2);
        for (byte value : bytes) text.append(Character.forDigit((value >> 4) & 15, 16)).append(Character.forDigit(value & 15, 16));
        return text.toString();
    }

    private static void delete(File file) {
        File[] children = file.listFiles();
        if (children != null) for (File child : children) delete(child);
        if (file.exists() && !file.delete()) Log.i(TAG, "Left behind: " + file.getName());
    }
}
