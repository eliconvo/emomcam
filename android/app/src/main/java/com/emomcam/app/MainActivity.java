package com.emomcam.app;

import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.Context;
import android.hardware.camera2.CameraCharacteristics;
import android.hardware.camera2.CameraManager;
import android.media.MediaScannerConnection;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.provider.MediaStore;
import android.util.Base64;
import android.util.Range;
import android.webkit.JavascriptInterface;
import android.webkit.WebSettings;
import android.webkit.WebView;
import com.getcapacitor.BridgeActivity;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.OutputStream;
import java.util.ArrayList;
import java.util.Collections;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.json.JSONArray;
import org.json.JSONObject;

public class MainActivity extends BridgeActivity {

    private static class PendingVideoUpload {
        final File tempFile;
        final String mimeType;
        final String fileName;

        PendingVideoUpload(File tempFile, String mimeType, String fileName) {
            this.tempFile = tempFile;
            this.mimeType = mimeType;
            this.fileName = fileName;
        }
    }

    private final Map<String, PendingVideoUpload> pendingVideoUploads = new HashMap<>();

    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(WideCameraPlugin.class);
        super.onCreate(savedInstanceState);

        WebView webView = getBridge().getWebView();
        if (webView != null) {
            WebSettings settings = webView.getSettings();
            settings.setMediaPlaybackRequiresUserGesture(false);
            webView.addJavascriptInterface(new EmomcamBridge(), "EmomcamAndroid");
            webView.addJavascriptInterface(new EmomcamCameraBridge(), "EmomcamCamera");
        }
    }

    @Override
    public void onDestroy() {
        for (PendingVideoUpload pending : pendingVideoUploads.values()) {
            //noinspection ResultOfMethodCallIgnored
            pending.tempFile.delete();
        }
        pendingVideoUploads.clear();
        super.onDestroy();
    }

    private static class RearCameraSpec {
        final String cameraId;
        final float focalLengthMm;
        final float minZoom;
        final float maxZoom;

        RearCameraSpec(String cameraId, float focalLengthMm, float minZoom, float maxZoom) {
            this.cameraId = cameraId;
            this.focalLengthMm = focalLengthMm;
            this.minZoom = minZoom;
            this.maxZoom = maxZoom;
        }
    }

    private String writeTempFileToGallery(File sourceFile, String safeMime, String safeName)
        throws IOException {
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
            byte[] buffer = new byte[64 * 1024];
            try (FileInputStream in = new FileInputStream(sourceFile);
                 OutputStream out = resolver.openOutputStream(itemUri)) {
                if (out == null) {
                    return "error:Could not open output stream";
                }
                int read;
                while ((read = in.read(buffer)) != -1) {
                    out.write(buffer, 0, read);
                }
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
            byte[] buffer = new byte[64 * 1024];
            try (FileInputStream in = new FileInputStream(sourceFile);
                 FileOutputStream out = new FileOutputStream(outFile)) {
                int read;
                while ((read = in.read(buffer)) != -1) {
                    out.write(buffer, 0, read);
                }
            }
            MediaScannerConnection.scanFile(
                MainActivity.this,
                new String[] { outFile.getAbsolutePath() },
                new String[] { safeMime },
                null
            );
            return "ok";
        }
    }

    private class EmomcamBridge {

        @JavascriptInterface
        public String beginVideoSave(String mimeType, String fileName) {
            try {
                String safeMime =
                    (mimeType != null && !mimeType.isEmpty()) ? mimeType : "video/mp4";
                String safeName =
                    (fileName != null && !fileName.isEmpty()) ? fileName : "emomcam-workout.mp4";
                File tempFile = File.createTempFile("emomcam-upload-", ".tmp", getCacheDir());
                String uploadId = UUID.randomUUID().toString();
                pendingVideoUploads.put(uploadId, new PendingVideoUpload(tempFile, safeMime, safeName));
                return uploadId;
            } catch (Exception e) {
                return "error:" + (e.getMessage() != null ? e.getMessage() : "Unable to start upload");
            }
        }

        @JavascriptInterface
        public String appendVideoChunk(String uploadId, String base64Chunk) {
            PendingVideoUpload pending = pendingVideoUploads.get(uploadId);
            if (pending == null) {
                return "error:Unknown upload session";
            }
            try {
                byte[] chunkBytes = Base64.decode(base64Chunk, Base64.DEFAULT);
                try (FileOutputStream out = new FileOutputStream(pending.tempFile, true)) {
                    out.write(chunkBytes);
                }
                return "ok";
            } catch (Exception e) {
                return "error:" + (e.getMessage() != null ? e.getMessage() : "Chunk write failed");
            }
        }

        @JavascriptInterface
        public String finishVideoSave(String uploadId) {
            PendingVideoUpload pending = pendingVideoUploads.remove(uploadId);
            if (pending == null) {
                return "error:Unknown upload session";
            }
            try {
                return writeTempFileToGallery(pending.tempFile, pending.mimeType, pending.fileName);
            } catch (Exception e) {
                return "error:" + (e.getMessage() != null ? e.getMessage() : "Save failed");
            } finally {
                //noinspection ResultOfMethodCallIgnored
                pending.tempFile.delete();
            }
        }

        @JavascriptInterface
        public void cancelVideoSave(String uploadId) {
            PendingVideoUpload pending = pendingVideoUploads.remove(uploadId);
            if (pending != null) {
                //noinspection ResultOfMethodCallIgnored
                pending.tempFile.delete();
            }
        }

        @JavascriptInterface
        public String saveVideo(String base64Data, String mimeType, String fileName) {
            try {
                String cleanBase64 = base64Data;
                int commaIndex = base64Data.indexOf(',');
                if (commaIndex >= 0) {
                    cleanBase64 = base64Data.substring(commaIndex + 1);
                }
                byte[] bytes = Base64.decode(cleanBase64, Base64.DEFAULT);
                String safeMime =
                    (mimeType != null && !mimeType.isEmpty()) ? mimeType : "video/mp4";
                String safeName =
                    (fileName != null && !fileName.isEmpty()) ? fileName : "emomcam-workout.mp4";
                File tempFile = File.createTempFile("emomcam-direct-", ".tmp", getCacheDir());
                try (FileOutputStream out = new FileOutputStream(tempFile)) {
                    out.write(bytes);
                }
                try {
                    return writeTempFileToGallery(tempFile, safeMime, safeName);
                } finally {
                    //noinspection ResultOfMethodCallIgnored
                    tempFile.delete();
                }
            } catch (Exception e) {
                return "error:" + (e.getMessage() != null ? e.getMessage() : "Save failed");
            }
        }
    }

    private class EmomcamCameraBridge {

        @JavascriptInterface
        public String getRearCameraSpecs() {
            JSONArray results = new JSONArray();
            try {
                CameraManager manager =
                    (CameraManager) getSystemService(Context.CAMERA_SERVICE);
                if (manager == null) {
                    return "[]";
                }

                List<RearCameraSpec> rearSpecs = new ArrayList<>();
                List<Float> focalValues = new ArrayList<>();

                for (String cameraId : manager.getCameraIdList()) {
                    CameraCharacteristics chars = manager.getCameraCharacteristics(cameraId);
                    Integer facing = chars.get(CameraCharacteristics.LENS_FACING);
                    if (facing == null || facing != CameraCharacteristics.LENS_FACING_BACK) {
                        continue;
                    }

                    float focalLengthMm = 0f;
                    float[] focals = chars.get(
                        CameraCharacteristics.LENS_INFO_AVAILABLE_FOCAL_LENGTHS
                    );
                    if (focals != null && focals.length > 0) {
                        focalLengthMm = focals[0];
                        focalValues.add(focalLengthMm);
                    }

                    float minZoom = 1.0f;
                    float maxZoom = 1.0f;
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                        Range<Float> zoomRange = chars.get(
                            CameraCharacteristics.CONTROL_ZOOM_RATIO_RANGE
                        );
                        if (zoomRange != null) {
                            minZoom = zoomRange.getLower();
                            maxZoom = zoomRange.getUpper();
                        }
                    }

                    rearSpecs.add(new RearCameraSpec(cameraId, focalLengthMm, minZoom, maxZoom));
                }

                float baselineFocal = 0f;
                if (!focalValues.isEmpty()) {
                    List<Float> sorted = new ArrayList<>(focalValues);
                    Collections.sort(sorted);
                    baselineFocal = sorted.get(sorted.size() / 2);
                }

                for (RearCameraSpec spec : rearSpecs) {
                    boolean isUltraWide =
                        spec.minZoom <= 0.65f ||
                        (baselineFocal > 0f &&
                            spec.focalLengthMm > 0f &&
                            spec.focalLengthMm < baselineFocal * 0.72f);
                    boolean isTelephoto =
                        (baselineFocal > 0f &&
                            spec.focalLengthMm > 0f &&
                            spec.focalLengthMm > baselineFocal * 1.6f) ||
                        (spec.maxZoom >= 6.0f && !isUltraWide);

                    JSONObject obj = new JSONObject();
                    obj.put("cameraId", spec.cameraId);
                    obj.put("focalLengthMm", spec.focalLengthMm);
                    obj.put("minZoom", spec.minZoom);
                    obj.put("maxZoom", spec.maxZoom);
                    obj.put("isUltraWide", isUltraWide);
                    obj.put("isTelephoto", isTelephoto);
                    results.put(obj);
                }
            } catch (Exception ignored) {
                return "[]";
            }
            return results.toString();
        }
    }
}
