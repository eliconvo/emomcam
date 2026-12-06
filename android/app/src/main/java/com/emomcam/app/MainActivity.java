package com.emomcam.app;

import android.Manifest;
import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.Context;
import android.content.pm.PackageManager;
import android.graphics.Color;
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
import android.view.View;
import android.view.ViewGroup;
import android.webkit.JavascriptInterface;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.widget.FrameLayout;
import androidx.camera.core.Camera;
import androidx.camera.core.CameraSelector;
import androidx.camera.core.Preview;
import androidx.camera.core.ZoomState;
import androidx.camera.lifecycle.ProcessCameraProvider;
import androidx.camera.video.FallbackStrategy;
import androidx.camera.video.MediaStoreOutputOptions;
import androidx.camera.video.PendingRecording;
import androidx.camera.video.Quality;
import androidx.camera.video.QualitySelector;
import androidx.camera.video.Recorder;
import androidx.camera.video.Recording;
import androidx.camera.video.VideoCapture;
import androidx.camera.video.VideoRecordEvent;
import androidx.camera.view.PreviewView;
import androidx.core.app.ActivityCompat;
import androidx.core.content.ContextCompat;
import com.getcapacitor.BridgeActivity;
import com.google.common.util.concurrent.ListenableFuture;
import java.io.File;
import java.io.FileOutputStream;
import java.io.OutputStream;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.List;
import org.json.JSONArray;
import org.json.JSONObject;

public class MainActivity extends BridgeActivity {

    private static final int CAMERA_PERMISSION_REQUEST_CODE = 4201;

    private PreviewView nativePreviewView;
    private ProcessCameraProvider cameraProvider;
    private Camera activeCamera;
    private VideoCapture<Recorder> videoCapture;
    private Recording activeRecording;
    private float requestedZoomRatio = 1.0f;

    @Override
    public void onCreate(Bundle savedInstanceState) {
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
        stopCameraResources();
        super.onDestroy();
    }

    private void stopCameraResources() {
        if (activeRecording != null) {
            activeRecording.stop();
            activeRecording = null;
        }
        if (cameraProvider != null) {
            cameraProvider.unbindAll();
        }
        activeCamera = null;
        videoCapture = null;
        if (nativePreviewView != null) {
            ViewGroup parent = (ViewGroup) nativePreviewView.getParent();
            if (parent != null) {
                parent.removeView(nativePreviewView);
            }
            nativePreviewView = null;
        }
        WebView webView = getBridge() != null ? getBridge().getWebView() : null;
        if (webView != null) {
            webView.setBackgroundColor(Color.BLACK);
        }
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
                String safeMime =
                    (mimeType != null && !mimeType.isEmpty()) ? mimeType : "video/webm";
                String safeName =
                    (fileName != null && !fileName.isEmpty()) ? fileName : "emomcam-workout.webm";

                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                    ContentValues values = new ContentValues();
                    values.put(MediaStore.Video.Media.DISPLAY_NAME, safeName);
                    values.put(MediaStore.Video.Media.MIME_TYPE, safeMime);
                    values.put(
                        MediaStore.Video.Media.RELATIVE_PATH,
                        Environment.DIRECTORY_MOVIES + "/emomcam"
                    );
                    values.put(MediaStore.Video.Media.IS_PENDING, 1);

                    ContentResolver resolver = getContentResolver();
                    Uri collection =
                        MediaStore.Video.Media.getContentUri(MediaStore.VOLUME_EXTERNAL_PRIMARY);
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
                        Environment.getExternalStoragePublicDirectory(
                            Environment.DIRECTORY_MOVIES
                        ),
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

        @JavascriptInterface
        public String startNativeCamera(final String facing) {
            boolean hasCamera =
                ContextCompat.checkSelfPermission(MainActivity.this, Manifest.permission.CAMERA) ==
                PackageManager.PERMISSION_GRANTED;
            boolean hasAudio =
                ContextCompat.checkSelfPermission(
                    MainActivity.this,
                    Manifest.permission.RECORD_AUDIO
                ) ==
                PackageManager.PERMISSION_GRANTED;

            if (!hasCamera || !hasAudio) {
                ActivityCompat.requestPermissions(
                    MainActivity.this,
                    new String[] { Manifest.permission.CAMERA, Manifest.permission.RECORD_AUDIO },
                    CAMERA_PERMISSION_REQUEST_CODE
                );
                return "permission-requested";
            }

            runOnUiThread(() -> bindNativeCamera("user".equals(facing)));
            return "ok";
        }

        @JavascriptInterface
        public void setNativeZoom(final float zoomRatio) {
            requestedZoomRatio = Math.max(0.5f, zoomRatio);
            runOnUiThread(() -> {
                if (activeCamera == null) return;
                ZoomState zoomState = activeCamera.getCameraInfo().getZoomState().getValue();
                float minZoom = zoomState != null ? zoomState.getMinZoomRatio() : 1.0f;
                float maxZoom = zoomState != null ? zoomState.getMaxZoomRatio() : 1.0f;
                float clamped = Math.min(maxZoom, Math.max(minZoom, requestedZoomRatio));
                activeCamera.getCameraControl().setZoomRatio(clamped);
            });
        }

        @JavascriptInterface
        public void stopNativeCamera() {
            runOnUiThread(MainActivity.this::stopCameraResources);
        }

        @JavascriptInterface
        public String startNativeRecording() {
            if (videoCapture == null) {
                return "error:Native camera is not active";
            }
            if (activeRecording != null) {
                return "error:Recording is already active";
            }

            String fileName = "emomcam-" + System.currentTimeMillis() + ".mp4";
            ContentValues contentValues = new ContentValues();
            contentValues.put(MediaStore.MediaColumns.DISPLAY_NAME, fileName);
            contentValues.put(MediaStore.MediaColumns.MIME_TYPE, "video/mp4");
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                contentValues.put(
                    MediaStore.Video.Media.RELATIVE_PATH,
                    Environment.DIRECTORY_MOVIES + "/emomcam"
                );
            }

            MediaStoreOutputOptions outputOptions = new MediaStoreOutputOptions.Builder(
                getContentResolver(),
                MediaStore.Video.Media.EXTERNAL_CONTENT_URI
            )
                .setContentValues(contentValues)
                .build();

            PendingRecording pending = videoCapture
                .getOutput()
                .prepareRecording(MainActivity.this, outputOptions);

            if (
                ContextCompat.checkSelfPermission(
                    MainActivity.this,
                    Manifest.permission.RECORD_AUDIO
                ) ==
                PackageManager.PERMISSION_GRANTED
            ) {
                pending = pending.withAudioEnabled();
            }

            activeRecording = pending.start(
                ContextCompat.getMainExecutor(MainActivity.this),
                event -> {
                    if (event instanceof VideoRecordEvent.Finalize) {
                        activeRecording = null;
                    }
                }
            );
            return "ok";
        }

        @JavascriptInterface
        public void pauseNativeRecording() {
            if (activeRecording != null) {
                activeRecording.pause();
            }
        }

        @JavascriptInterface
        public void resumeNativeRecording() {
            if (activeRecording != null) {
                activeRecording.resume();
            }
        }

        @JavascriptInterface
        public void stopNativeRecording() {
            if (activeRecording != null) {
                activeRecording.stop();
                activeRecording = null;
            }
        }
    }

    private void bindNativeCamera(boolean useFrontCamera) {
        WebView webView = getBridge() != null ? getBridge().getWebView() : null;
        if (webView == null) return;

        ViewGroup parent = (ViewGroup) webView.getParent();
        if (parent == null) return;

        if (nativePreviewView == null) {
            nativePreviewView = new PreviewView(this);
            nativePreviewView.setImplementationMode(PreviewView.ImplementationMode.COMPATIBLE);
            nativePreviewView.setScaleType(PreviewView.ScaleType.FILL_CENTER);
            FrameLayout.LayoutParams params = new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT
            );
            int webIndex = parent.indexOfChild(webView);
            parent.addView(nativePreviewView, Math.max(0, webIndex), params);
        }
        webView.setBackgroundColor(Color.TRANSPARENT);
        webView.setLayerType(View.LAYER_TYPE_HARDWARE, null);

        ListenableFuture<ProcessCameraProvider> providerFuture =
            ProcessCameraProvider.getInstance(this);
        providerFuture.addListener(
            () -> {
                try {
                    cameraProvider = providerFuture.get();
                    cameraProvider.unbindAll();

                    Preview preview = new Preview.Builder().build();
                    preview.setSurfaceProvider(nativePreviewView.getSurfaceProvider());

                    QualitySelector qualitySelector = QualitySelector.fromOrderedList(
                        Arrays.asList(Quality.UHD, Quality.FHD, Quality.HD),
                        FallbackStrategy.higherQualityOrLowerThan(Quality.FHD)
                    );
                    Recorder recorder = new Recorder.Builder()
                        .setQualitySelector(qualitySelector)
                        .build();
                    videoCapture = VideoCapture.withOutput(recorder);

                    CameraSelector selector = useFrontCamera
                        ? CameraSelector.DEFAULT_FRONT_CAMERA
                        : CameraSelector.DEFAULT_BACK_CAMERA;

                    activeCamera = cameraProvider.bindToLifecycle(
                        MainActivity.this,
                        selector,
                        preview,
                        videoCapture
                    );

                    ZoomState zoomState =
                        activeCamera.getCameraInfo().getZoomState().getValue();
                    if (zoomState != null) {
                        float clamped = Math.min(
                            zoomState.getMaxZoomRatio(),
                            Math.max(zoomState.getMinZoomRatio(), requestedZoomRatio)
                        );
                        activeCamera.getCameraControl().setZoomRatio(clamped);
                    }
                } catch (Exception ignored) {
                    // Fall back cleanly if CameraX binding fails on device.
                }
            },
            ContextCompat.getMainExecutor(this)
        );
    }
}
