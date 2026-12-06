package com.emomcam.app;

import android.content.ContentResolver;
import android.content.ContentValues;
import android.media.MediaScannerConnection;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.provider.MediaStore;
import android.util.Base64;
import android.webkit.JavascriptInterface;
import android.webkit.WebSettings;
import android.webkit.WebView;
import com.getcapacitor.BridgeActivity;
import java.io.File;
import java.io.FileOutputStream;
import java.io.OutputStream;

public class MainActivity extends BridgeActivity {

    @Override
    public void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        WebView webView = getBridge().getWebView();
        if (webView != null) {
            WebSettings settings = webView.getSettings();
            settings.setMediaPlaybackRequiresUserGesture(false);
            webView.addJavascriptInterface(new EmomcamBridge(), "EmomcamAndroid");
        }
    }

    private class EmomcamBridge {

        @JavascriptInterface
        public String saveVideo(String base64Data, String mimeType, String fileName) {
            try {
                String cleanBase64 = base64Data;
                int commaIndex = base64Data.indexOf(',');
                if (commaIndex >= 0) {
                    cleanBase64 = base64Data.substring(commaIndex + 1);
                }
                byte[] bytes = Base64.decode(cleanBase64, Base64.DEFAULT);
                String safeMime = (mimeType != null && !mimeType.isEmpty()) ? mimeType : "video/webm";
                String safeName = (fileName != null && !fileName.isEmpty()) ? fileName : "emomcam-workout.webm";

                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                    ContentValues values = new ContentValues();
                    values.put(MediaStore.Video.Media.DISPLAY_NAME, safeName);
                    values.put(MediaStore.Video.Media.MIME_TYPE, safeMime);
                    values.put(MediaStore.Video.Media.RELATIVE_PATH, Environment.DIRECTORY_MOVIES + "/emomcam");
                    values.put(MediaStore.Video.Media.IS_PENDING, 1);

                    ContentResolver resolver = getContentResolver();
                    Uri collection = MediaStore.Video.Media.getContentUri(MediaStore.VOLUME_EXTERNAL_PRIMARY);
                    Uri itemUri = resolver.insert(collection, values);
                    if (itemUri == null) {
                        return "error:Could not create MediaStore entry";
                    }
                    try (OutputStream out = resolver.openOutputStream(itemUri)) {
                        if (out == null) {
                            return "error:Could not open output stream";
                        }
                        out.write(bytes);
                    }
                    values.clear();
                    values.put(MediaStore.Video.Media.IS_PENDING, 0);
                    resolver.update(itemUri, values, null, null);
                    return "ok";
                } else {
                    File moviesDir = new File(
                        Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_MOVIES),
                        "emomcam"
                    );
                    if (!moviesDir.exists() && !moviesDir.mkdirs()) {
                        return "error:Could not create Movies/emomcam directory";
                    }
                    File outFile = new File(moviesDir, safeName);
                    try (FileOutputStream out = new FileOutputStream(outFile)) {
                        out.write(bytes);
                    }
                    MediaScannerConnection.scanFile(
                        MainActivity.this,
                        new String[] { outFile.getAbsolutePath() },
                        new String[] { safeMime },
                        null
                    );
                    return "ok";
                }
            } catch (Exception e) {
                return "error:" + (e.getMessage() != null ? e.getMessage() : "Save failed");
            }
        }
    }
}
