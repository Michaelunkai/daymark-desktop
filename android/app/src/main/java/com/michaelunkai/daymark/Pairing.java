package com.michaelunkai.daymark;

import android.content.Context;

import org.json.JSONArray;
import org.json.JSONObject;

import java.net.HttpURLConnection;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;

/** Gets the workspace key from the PC. Blocking; call it from a background thread. */
final class Pairing {
    enum Result { PAIRED, PASSWORD_NEEDED, PASSWORD_WRONG, TOO_MANY_ATTEMPTS, NOT_REACHABLE }

    private Pairing() {}

    static Result pair(Context context, List<String> addresses, String password) {
        Result worst = Result.NOT_REACHABLE;
        for (String address : addresses) {
            HttpURLConnection connection = null;
            try {
                connection = ServerAddresses.open(address, "/api/pair", 4_000, 8_000);
                connection.setRequestMethod("POST");
                connection.setRequestProperty("X-Daymark-Pair", "1");
                if (password != null && !password.isEmpty()) connection.setRequestProperty("Authorization", "Bearer " + password);
                connection.setDoOutput(true);
                connection.getOutputStream().close();
                int status = connection.getResponseCode();
                if (status == 200) {
                    JSONObject answer = new JSONObject(new String(ServerAddresses.read(connection.getInputStream(), 20_000), StandardCharsets.UTF_8));
                    String key = answer.optString("key");
                    if (!key.matches("[A-Za-z0-9_-]{22}")) continue;
                    ServerAddresses.preferences(context).edit().putString(ServerAddresses.SYNC_KEY_PREF, key).apply();
                    List<String> hosts = new ArrayList<>();
                    hosts.add(address);
                    JSONArray reported = answer.optJSONArray("hosts");
                    for (int index = 0; reported != null && index < reported.length(); index += 1) hosts.add(reported.optString(index));
                    ServerAddresses.remember(context, hosts);
                    ServerAddresses.markWorking(ServerAddresses.clean(address));
                    return Result.PAIRED;
                }
                if (status == 401) {
                    String body = connection.getErrorStream() == null ? "" : new String(ServerAddresses.read(connection.getErrorStream(), 5_000), StandardCharsets.UTF_8);
                    if (body.contains("too_many_attempts")) return Result.TOO_MANY_ATTEMPTS;
                    worst = password == null || password.isEmpty() ? Result.PASSWORD_NEEDED : Result.PASSWORD_WRONG;
                }
            } catch (Exception unreachable) {
                // Try the next address.
            } finally {
                if (connection != null) connection.disconnect();
            }
        }
        return worst;
    }
}
