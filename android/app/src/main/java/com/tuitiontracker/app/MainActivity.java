package com.tuitiontracker.app;

import android.app.Activity;
import android.content.ContentValues;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.print.PrintAttributes;
import android.print.PrintManager;
import android.provider.MediaStore;
import android.util.Base64;
import android.view.View;
import android.webkit.CookieManager;
import android.webkit.JavascriptInterface;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.ProgressBar;
import android.widget.TextView;
import android.widget.Toast;

import java.io.File;
import java.io.FileOutputStream;
import java.io.OutputStream;

/**
 * Thin, self-hosted wrapper around the Tuition Tracker web app.
 *
 * The records live in the Node.js server, so this APK is a browser shell pointed at wherever you
 * deployed it (a PC on the same Wi-Fi, a VPS, Render, …). The address is configurable on first
 * launch and whenever the server can't be reached; long-press the screen to change it later.
 */
public class MainActivity extends Activity {

    private WebView webView;
    private ProgressBar progress;
    private View setupPanel; // ScrollView in the layout — keep the generic type
    private EditText urlField;
    private TextView setupMessage;

    private SharedPreferences prefs;
    private String serverUrl = "";

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        try {
            setContentView(R.layout.activity_main);
            initUi();
        } catch (Throwable t) {
            showFatal(t); // never die silently: print the reason on screen
        }
    }

    /** Startup failure screen — shows the real exception text so problems are diagnosable. */
    private void showFatal(Throwable t) {
        try {
            java.io.StringWriter sw = new java.io.StringWriter();
            t.printStackTrace(new java.io.PrintWriter(sw));
            LinearLayout box = new LinearLayout(this);
            box.setOrientation(LinearLayout.VERTICAL);
            box.setPadding(48, 120, 48, 48);
            TextView title = new TextView(this);
            title.setText("Tuition Tracker could not start");
            title.setTextSize(18);
            title.setPadding(0, 0, 0, 24);
            TextView detail = new TextView(this);
            detail.setText(sw.toString());
            detail.setTextSize(11);
            box.addView(title);
            box.addView(detail);
            setContentView(box);
        } catch (Throwable ignored) {
            // nothing more we can do
        }
    }

    private void initUi() {

        webView = findViewById(R.id.webView);
        progress = findViewById(R.id.progress);
        setupPanel = findViewById(R.id.setupPanel);
        urlField = findViewById(R.id.urlField);
        setupMessage = findViewById(R.id.setupMessage);

        prefs = getSharedPreferences("tuition_tracker", Context.MODE_PRIVATE);
        serverUrl = prefs.getString("server_url", "");

        WebSettings settings = webView.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true); // the web app keeps its sign-in token in localStorage
        settings.setDatabaseEnabled(true);
        settings.setUseWideViewPort(true);
        settings.setLoadWithOverviewMode(true);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_ALWAYS_ALLOW);
        settings.setUserAgentString(settings.getUserAgentString() + " TuitionTrackerApp/1.0");

        CookieManager.getInstance().setAcceptCookie(true);
        CookieManager.getInstance().setAcceptThirdPartyCookies(webView, true);

        webView.addJavascriptInterface(new Bridge(), "AndroidBridge");

        webView.setWebViewClient(new WebViewClient() {
            @Override
            public void onPageFinished(WebView view, String url) {
                progress.setVisibility(View.GONE);
                // route window.print() (receipts, reports) to the Android print dialog
                view.evaluateJavascript(
                        "(function(){ if (window.__ttNativePrint) return; window.__ttNativePrint = true;"
                                + " window.print = function(){ try { AndroidBridge.printPage(); } catch (e) {} }; })();",
                        null);
            }

            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                return openExternally(request.getUrl().toString());
            }

            @Override
            public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
                if (request.isForMainFrame()) {
                    progress.setVisibility(View.GONE);
                    showSetup("Can’t reach the server. Check the address, or start the server on your computer.\n\n"
                            + error.getDescription());
                }
            }
        });

        webView.setWebChromeClient(new WebChromeClient() {
            @Override
            public void onProgressChanged(WebView view, int newProgress) {
                if (newProgress > 0 && newProgress < 100) {
                    progress.setVisibility(View.VISIBLE);
                    progress.setProgress(newProgress);
                }
            }
        });

        // long-press anywhere to change the server address later
        webView.setOnLongClickListener(new View.OnLongClickListener() {
            @Override
            public boolean onLongClick(View v) {
                showSetup(null);
                return true;
            }
        });

        Button connect = findViewById(R.id.connectButton);
        connect.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                String entered = normalizeUrl(urlField.getText().toString());
                if (entered.isEmpty()) {
                    setupMessage.setText(R.string.invalid_url);
                    return;
                }
                serverUrl = entered;
                prefs.edit().putString("server_url", entered).apply();
                hideSetup();
                loadApp();
            }
        });

        Button forget = findViewById(R.id.forgetButton);
        forget.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                prefs.edit().remove("server_url").apply();
                serverUrl = "";
                webView.clearCache(true);
                CookieManager.getInstance().removeAllCookies(null);
                showSetup(getString(R.string.cleared));
            }
        });

        if (serverUrl.isEmpty()) {
            showSetup(getString(R.string.first_run_help));
        } else {
            loadApp();
        }
    }

    private void loadApp() {
        hideSetup();
        progress.setVisibility(View.VISIBLE);
        webView.loadUrl(serverUrl);
    }

    private void showSetup(String message) {
        setupPanel.setVisibility(View.VISIBLE);
        webView.setVisibility(View.INVISIBLE);
        progress.setVisibility(View.GONE);
        urlField.setText(serverUrl);
        setupMessage.setText(message != null ? message : getString(R.string.first_run_help));
    }

    private void hideSetup() {
        setupPanel.setVisibility(View.GONE);
        webView.setVisibility(View.VISIBLE);
    }

    private String normalizeUrl(String raw) {
        String value = raw == null ? "" : raw.trim();
        if (value.isEmpty()) return "";
        if (!value.startsWith("http://") && !value.startsWith("https://")) value = "https://" + value;
        while (value.endsWith("/")) value = value.substring(0, value.length() - 1);
        Uri uri = Uri.parse(value);
        return uri.getHost() == null ? "" : value;
    }

    /** tel:, sms:, mailto: … go to the system apps; normal links stay inside the WebView. */
    private boolean openExternally(String url) {
        if (url.startsWith("http://") || url.startsWith("https://") || url.startsWith("file:")
                || url.startsWith("about:") || url.startsWith("javascript:")) {
            return false;
        }
        try {
            startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse(url)));
        } catch (Exception e) {
            Toast.makeText(this, R.string.no_app_for_link, Toast.LENGTH_SHORT).show();
        }
        return true;
    }

    @Override
    public void onBackPressed() {
        if (setupPanel.getVisibility() != View.VISIBLE && webView.canGoBack()) {
            webView.goBack();
        } else {
            super.onBackPressed();
        }
    }

    @Override
    protected void onPause() {
        super.onPause();
        CookieManager.getInstance().flush();
    }

    /** Bridge used by app.js for things a WebView cannot do by itself. */
    public class Bridge {

        /** Save an exported CSV / JSON file into the phone's Downloads folder. */
        @JavascriptInterface
        public String saveFile(String filename, String mimeType, String base64Data) {
            try {
                byte[] bytes = Base64.decode(base64Data, Base64.DEFAULT);
                String safeName = filename.replaceAll("[^A-Za-z0-9._-]", "_");
                String mime = (mimeType == null || mimeType.isEmpty())
                        ? "application/octet-stream" : mimeType;

                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                    ContentValues values = new ContentValues();
                    values.put(MediaStore.Downloads.DISPLAY_NAME, safeName);
                    values.put(MediaStore.Downloads.MIME_TYPE, mime);
                    values.put(MediaStore.Downloads.IS_PENDING, 1);
                    android.net.Uri item = getContentResolver()
                            .insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values);
                    if (item == null) throw new Exception("Could not create the file");
                    OutputStream out = getContentResolver().openOutputStream(item);
                    if (out != null) {
                        out.write(bytes);
                        out.close();
                    }
                    values.clear();
                    values.put(MediaStore.Downloads.IS_PENDING, 0);
                    getContentResolver().update(item, values, null, null);
                    return "Downloads/" + safeName;
                }

                File dir = new File(getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS), "");
                if (!dir.exists()) dir.mkdirs();
                File file = new File(dir, safeName);
                FileOutputStream out = new FileOutputStream(file);
                out.write(bytes);
                out.close();
                return file.getAbsolutePath();
            } catch (Exception e) {
                throw new RuntimeException(e.getMessage() == null ? "Save failed" : e.getMessage());
            }
        }

        /** Share a receipt or report as text through WhatsApp, Gmail, etc. */
        @JavascriptInterface
        public void shareText(final String text) {
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    try {
                        Intent send = new Intent(Intent.ACTION_SEND);
                        send.setType("text/plain");
                        send.putExtra(Intent.EXTRA_TEXT, text);
                        startActivity(Intent.createChooser(send, getString(R.string.share_with)));
                    } catch (Exception e) {
                        Toast.makeText(MainActivity.this, R.string.share_failed, Toast.LENGTH_SHORT).show();
                    }
                }
            });
        }

        /** Print, or save as PDF, whatever the page's print stylesheet exposes. */
        @JavascriptInterface
        public void printPage() {
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    try {
                        PrintManager printManager = (PrintManager) getSystemService(Context.PRINT_SERVICE);
                        printManager.print("Tuition Tracker",
                                webView.createPrintDocumentAdapter("Tuition Tracker"),
                                new PrintAttributes.Builder().build());
                    } catch (Exception e) {
                        Toast.makeText(MainActivity.this, R.string.print_failed, Toast.LENGTH_SHORT).show();
                    }
                }
            });
        }

        @JavascriptInterface
        public String version() {
            return "1.0";
        }
    }
}
