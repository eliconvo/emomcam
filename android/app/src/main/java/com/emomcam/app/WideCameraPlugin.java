package com.emomcam.app;

import android.Manifest;
import android.content.Context;
import android.content.pm.PackageManager;
import android.graphics.Bitmap;
import android.hardware.camera2.CameraCharacteristics;
import android.hardware.camera2.CameraManager;
import android.os.Build;
import android.util.Base64;
import android.util.Size;
import android.util.SizeF;
import android.view.Surface;
import androidx.camera.camera2.interop.Camera2CameraInfo;
import androidx.camera.camera2.interop.Camera2Interop;
import androidx.camera.camera2.interop.ExperimentalCamera2Interop;
import androidx.camera.core.Camera;
import androidx.camera.core.CameraInfo;
import androidx.camera.core.CameraSelector;
import androidx.camera.core.ImageAnalysis;
import androidx.camera.core.ImageProxy;
import androidx.camera.core.ZoomState;
import androidx.camera.lifecycle.ProcessCameraProvider;
import androidx.core.content.ContextCompat;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.google.common.util.concurrent.ListenableFuture;
import java.io.ByteArrayOutputStream;
import java.util.Collections;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicReference;

/** Native fallback for Android WebViews that only expose the main camera. */
@CapacitorPlugin(name = "WideCamera")
@ExperimentalCamera2Interop
public class WideCameraPlugin extends Plugin {
    private final ExecutorService worker = Executors.newSingleThreadExecutor();
    private final AtomicReference<PluginCall> waiting = new AtomicReference<>();
    private ProcessCameraProvider provider;
    private ImageAnalysis analysis;
    private volatile int generation;
    private volatile boolean ready;

    // Compare field of view, not focal length alone: macro sensors can be very small.
    private static float normalizedFocal(CameraCharacteristics c) {
        SizeF size = c.get(CameraCharacteristics.SENSOR_INFO_PHYSICAL_SIZE);
        float[] f = c.get(CameraCharacteristics.LENS_INFO_AVAILABLE_FOCAL_LENGTHS);
        if (size == null || size.getWidth() <= 0 || f == null || f.length == 0) return 0;
        return f[0] / size.getWidth();
    }

    @PluginMethod
    public void start(PluginCall call) {
        getActivity().runOnUiThread(() -> {
            if (ContextCompat.checkSelfPermission(getContext(), Manifest.permission.CAMERA)
                    != PackageManager.PERMISSION_GRANTED) {
                call.reject("Enable camera access first.");
                return;
            }
            release();
            int session = generation;
            ListenableFuture<ProcessCameraProvider> future = ProcessCameraProvider.getInstance(getContext());
            future.addListener(() -> {
                if (session != generation) { call.reject("Camera closed"); return; }
                try {
                    provider = future.get();
                    bindWide(call, session);
                } catch (Exception e) {
                    release();
                    call.reject("No accessible Android ultra-wide camera.", e);
                }
            }, ContextCompat.getMainExecutor(getContext()));
        });
    }

    private void bindWide(PluginCall call, int session) throws Exception {
        CameraManager manager = (CameraManager) getContext().getSystemService(Context.CAMERA_SERVICE);
        CameraInfo main = CameraSelector.DEFAULT_BACK_CAMERA.filter(provider.getAvailableCameraInfos()).get(0);
        String mainId = Camera2CameraInfo.from(main).getCameraId();
        CameraCharacteristics base = manager.getCameraCharacteristics(mainId);
        ZoomState zoom = main.getZoomState().getValue();
        float ratio = zoom == null ? 1 : Math.max(0.5f, zoom.getMinZoomRatio());
        CameraInfo selected = main;
        String physicalId = null;
        if (ratio > 0.7f) {
            float normal = normalizedFocal(base);
            float best = 0.75f;
            if (normal > 0) {
                for (CameraInfo info : CameraSelector.DEFAULT_BACK_CAMERA.filter(provider.getAvailableCameraInfos())) {
                    String id = Camera2CameraInfo.from(info).getCameraId();
                    float relative = normalizedFocal(manager.getCameraCharacteristics(id)) / normal;
                    if (relative > 0 && relative < best) {
                        selected = info;
                        best = relative;
                    }
                }
                if (Build.VERSION.SDK_INT >= 28 && selected == main) {
                    for (String id : base.getPhysicalCameraIds()) {
                        try {
                            float relative = normalizedFocal(manager.getCameraCharacteristics(id)) / normal;
                            if (relative > 0 && relative < best) {
                                physicalId = id;
                                best = relative;
                            }
                        } catch (Exception ignored) { /* Hidden sensor */ }
                    }
                }
            }
            if (selected == main && physicalId == null) throw new IllegalStateException("No wide sensor");
            ratio = 1;
        }

        final CameraInfo target = selected;
        CameraSelector selector = new CameraSelector.Builder().addCameraFilter(
            cameras -> cameras.contains(target) ? Collections.singletonList(target) : Collections.emptyList()
        ).build();
        ImageAnalysis.Builder builder = new ImageAnalysis.Builder()
            .setTargetRotation(Surface.ROTATION_0)
            .setTargetResolution(new Size(720, 1280))
            .setOutputImageRotationEnabled(true)
            .setBackpressureStrategy(ImageAnalysis.STRATEGY_KEEP_ONLY_LATEST);
        if (physicalId != null) new Camera2Interop.Extender<>(builder).setPhysicalCameraId(physicalId);
        analysis = builder.build();
        analysis.setAnalyzer(worker, image -> sendFrame(image, session));
        Camera camera = provider.bindToLifecycle(getActivity(), selector, analysis);
        if (ratio == 1) {
            ready = true;
            call.resolve();
            return;
        }
        ListenableFuture<Void> setZoom = camera.getCameraControl().setZoomRatio(ratio);
        setZoom.addListener(() -> {
            if (session != generation) { call.reject("Camera closed"); return; }
            try {
                setZoom.get();
                ready = true;
                call.resolve();
            } catch (Exception e) {
                release();
                call.reject("Android rejected wide zoom.", e);
            }
        }, ContextCompat.getMainExecutor(getContext()));
    }

    @PluginMethod
    public void frame(PluginCall call) {
        if (!ready || !waiting.compareAndSet(null, call)) call.reject("Camera unavailable");
    }

    // At most one requested frame. Drop stale frames instead of queuing encoded video.
    private void sendFrame(ImageProxy image, int session) {
        try {
            if (generation != session || !ready) return;
            PluginCall call = waiting.getAndSet(null);
            if (call == null) return;
            try {
                Bitmap bitmap = image.toBitmap();
                ByteArrayOutputStream bytes = new ByteArrayOutputStream();
                try { bitmap.compress(Bitmap.CompressFormat.JPEG, 85, bytes); }
                finally { bitmap.recycle(); }
                JSObject result = new JSObject();
                result.put("jpeg", Base64.encodeToString(bytes.toByteArray(), Base64.NO_WRAP));
                call.resolve(result);
            } catch (Exception e) { call.reject("Frame unavailable", e); }
        } finally { image.close(); }
    }

    private void release() {
        generation++;
        ready = false;
        PluginCall call = waiting.getAndSet(null);
        if (call != null) call.reject("Camera closed");
        if (analysis != null) {
            analysis.clearAnalyzer();
            provider.unbind(analysis);
            analysis = null;
        }
    }

    @PluginMethod
    public void stop(PluginCall call) {
        getActivity().runOnUiThread(() -> { release(); call.resolve(); });
    }

    @Override protected void handleOnDestroy() {
        release();
        worker.shutdown();
    }
}
