package com.michaelunkai.daymark;

import android.annotation.SuppressLint;
import android.content.Context;
import android.graphics.Color;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.text.InputType;
import android.view.Gravity;
import android.view.View;
import android.view.inputmethod.EditorInfo;
import android.view.inputmethod.InputMethodManager;
import android.widget.Button;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;

/** Shown only while the phone is not connected to a PC. */
@SuppressLint("ViewConstructor")
final class PairingView extends ScrollView {
    interface Listener {
        void onConnect(String address, String password);
    }

    private static final int TEXT = Color.rgb(242, 245, 248);
    private static final int MUTED = Color.rgb(179, 189, 200);
    private static final int ACCENT = Color.rgb(45, 226, 197);

    private final EditText address;
    private final EditText password;
    private final Button connect;
    private final TextView message;

    PairingView(Context context, String suggested, Listener listener) {
        super(context);
        setBackgroundColor(Color.BLACK);
        setFillViewport(true);
        setClickable(true);
        LinearLayout column = new LinearLayout(context);
        column.setOrientation(LinearLayout.VERTICAL);
        column.setGravity(Gravity.CENTER_VERTICAL);
        column.setPadding(dp(24), dp(32), dp(24), dp(32));
        addView(column, new LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.WRAP_CONTENT));

        TextView title = text(context, "Connect to your PC", 26, TEXT);
        title.setTypeface(Typeface.DEFAULT_BOLD);
        column.addView(title);
        TextView hint = text(context, "On the PC open Daymark, then Settings, then Connect a phone, and scan the code with the camera. Or type the address and the password here.", 16, MUTED);
        hint.setPadding(0, dp(8), 0, dp(24));
        column.addView(hint);

        address = field(context, "PC address", InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_URI);
        address.setText(suggested == null ? "" : suggested.replaceFirst("^http://", "").replaceFirst(":18780$", ""));
        address.setImeOptions(EditorInfo.IME_ACTION_NEXT);
        column.addView(address, row());
        password = field(context, "Connection password", InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_PASSWORD);
        password.setImeOptions(EditorInfo.IME_ACTION_GO);
        password.setOnEditorActionListener((view, action, event) -> {
            submit(listener);
            return true;
        });
        column.addView(password, row());

        message = text(context, "", 15, Color.rgb(255, 155, 143));
        message.setPadding(dp(2), 0, 0, dp(12));
        message.setAccessibilityLiveRegion(View.ACCESSIBILITY_LIVE_REGION_POLITE);
        message.setVisibility(GONE);
        column.addView(message);

        connect = new Button(context);
        connect.setAllCaps(false);
        connect.setText(R.string.connect);
        connect.setTextSize(17);
        connect.setTypeface(Typeface.DEFAULT_BOLD);
        connect.setTextColor(Color.rgb(4, 17, 14));
        connect.setBackground(rounded(ACCENT, 0));
        connect.setStateListAnimator(null);
        connect.setOnClickListener(view -> submit(listener));
        LinearLayout.LayoutParams button = row();
        button.height = dp(54);
        column.addView(connect, button);
    }

    private void submit(Listener listener) {
        hideKeyboard();
        listener.onConnect(address.getText().toString(), password.getText().toString());
    }

    void hideKeyboard() {
        InputMethodManager manager = getContext().getSystemService(InputMethodManager.class);
        if (manager != null) manager.hideSoftInputFromWindow(getWindowToken(), 0);
    }

    void setBusy(boolean busy) {
        connect.setEnabled(!busy);
        connect.setAlpha(busy ? 0.6f : 1f);
        connect.setText(busy ? R.string.connecting : R.string.connect);
        if (busy) message.setVisibility(GONE);
    }

    void showResult(Pairing.Result result, boolean tried) {
        String text = "";
        if (result == Pairing.Result.PASSWORD_WRONG) text = "That password is not right.";
        else if (result == Pairing.Result.TOO_MANY_ATTEMPTS) text = "Too many wrong attempts. Wait 15 minutes, then try again.";
        else if (result == Pairing.Result.NOT_REACHABLE) text = tried ? "The PC did not answer. Check that it is on, and that Tailscale is on or both use the same Wi-Fi." : "";
        else if (result == Pairing.Result.PASSWORD_NEEDED) text = tried ? "Type the connection password." : "";
        message.setText(text);
        message.setVisibility(text.isEmpty() ? GONE : VISIBLE);
    }

    private TextView text(Context context, String value, int size, int color) {
        TextView view = new TextView(context);
        view.setText(value);
        view.setTextSize(size);
        view.setTextColor(color);
        view.setLineSpacing(dp(3), 1f);
        return view;
    }

    private EditText field(Context context, String label, int type) {
        EditText view = new EditText(context);
        view.setHint(label);
        view.setContentDescription(label);
        view.setInputType(type);
        view.setSingleLine(true);
        view.setTextSize(17);
        view.setTextColor(TEXT);
        view.setHintTextColor(Color.rgb(148, 160, 172));
        view.setPadding(dp(16), 0, dp(16), 0);
        view.setBackground(rounded(Color.rgb(20, 24, 31), Color.rgb(52, 61, 73)));
        return view;
    }

    private GradientDrawable rounded(int fill, int stroke) {
        GradientDrawable shape = new GradientDrawable();
        shape.setColor(fill);
        shape.setCornerRadius(dp(14));
        if (stroke != 0) shape.setStroke(dp(1), stroke);
        return shape;
    }

    private LinearLayout.LayoutParams row() {
        LinearLayout.LayoutParams params = new LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, dp(54));
        params.bottomMargin = dp(12);
        return params;
    }

    private int dp(int value) {
        return Math.round(value * getResources().getDisplayMetrics().density);
    }
}
