// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Staedia
package io.github.staedia.carsense;

import android.Manifest;
import android.annotation.SuppressLint;
import android.bluetooth.BluetoothAdapter;
import android.bluetooth.BluetoothDevice;
import android.bluetooth.BluetoothManager;
import android.bluetooth.le.BluetoothLeScanner;
import android.bluetooth.le.ScanCallback;
import android.bluetooth.le.ScanResult;
import android.bluetooth.le.ScanSettings;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.net.Uri;

import androidx.core.content.FileProvider;

import androidx.core.content.ContextCompat;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;

import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.util.LinkedHashMap;
import java.util.Map;

/**
 * Connects to an ELM327-style OBD-II dongle over Bluetooth LE, classic
 * Bluetooth (serial) or Wi-Fi (TCP), and passes raw text both ways. All OBD
 * logic stays in the web app (app/js/core); this only moves bytes.
 *
 * JS API: requestAccess, scan, stopScanning, connect, write, disconnect,
 * shareText (save or send an export, e.g. the trip log CSV).
 * Events: "device" (during a scan), "data" ({text}), "disconnected" ({reason}).
 */
@CapacitorPlugin(
    name = "ObdLink",
    permissions = {
        @Permission(alias = "bluetooth", strings = { Manifest.permission.BLUETOOTH_SCAN, Manifest.permission.BLUETOOTH_CONNECT }),
        @Permission(alias = "location", strings = { Manifest.permission.ACCESS_FINE_LOCATION }),
    }
)
public class ObdLinkPlugin extends Plugin implements DongleLink.Listener {
    private final Handler main = new Handler(Looper.getMainLooper());
    private DongleLink link;

    // Scan state
    private PluginCall scanCall;
    private final Map<String, JSObject> found = new LinkedHashMap<>();
    private ScanCallback bleScan;
    private BroadcastReceiver classicReceiver;

    private String accessAlias() {
        return Build.VERSION.SDK_INT >= Build.VERSION_CODES.S ? "bluetooth" : "location";
    }

    private boolean hasAccess() {
        return getPermissionState(accessAlias()) == PermissionState.GRANTED;
    }

    private BluetoothAdapter adapter() {
        BluetoothManager m = (BluetoothManager) getContext().getSystemService(Context.BLUETOOTH_SERVICE);
        return m == null ? null : m.getAdapter();
    }

    /** Ask for Bluetooth permission. Resolves {granted, bluetoothOn}. */
    @PluginMethod
    public void requestAccess(PluginCall call) {
        if (hasAccess()) {
            accessResult(call);
        } else {
            requestPermissionForAlias(accessAlias(), call, "accessCallback");
        }
    }

    @PermissionCallback
    private void accessCallback(PluginCall call) {
        accessResult(call);
    }

    private void accessResult(PluginCall call) {
        BluetoothAdapter a = adapter();
        JSObject r = new JSObject();
        r.put("granted", hasAccess());
        r.put("bluetoothOn", a != null && a.isEnabled());
        r.put("hasBluetooth", a != null);
        call.resolve(r);
    }

    /**
     * Look for dongles for a few seconds: paired devices, Bluetooth LE
     * devices nearby and classic Bluetooth devices nearby. Each one is also
     * sent as a "device" event as soon as it's found.
     */
    @SuppressLint("MissingPermission")
    @PluginMethod
    public void scan(PluginCall call) {
        if (!hasAccess()) {
            call.reject("Bluetooth permission not granted", "NO_PERMISSION");
            return;
        }
        BluetoothAdapter a = adapter();
        if (a == null) {
            call.reject("This phone has no Bluetooth", "NO_BLUETOOTH");
            return;
        }
        if (!a.isEnabled()) {
            call.reject("Bluetooth is off", "BLUETOOTH_OFF");
            return;
        }
        stopScan();
        found.clear();
        scanCall = call;
        int seconds = Math.max(2, Math.min(20, call.getInt("seconds", 8)));

        try {
            for (BluetoothDevice d : a.getBondedDevices()) {
                int type = d.getType();
                if (type == BluetoothDevice.DEVICE_TYPE_LE) addDevice(d.getAddress(), d.getName(), "ble", true, null);
                else addDevice(d.getAddress(), d.getName(), "classic", true, null);
            }
        } catch (SecurityException ignored) { /* listed without paired devices */ }

        BluetoothLeScanner scanner = a.getBluetoothLeScanner();
        if (scanner != null) {
            bleScan = new ScanCallback() {
                @Override
                public void onScanResult(int callbackType, ScanResult result) {
                    BluetoothDevice d = result.getDevice();
                    String name = result.getScanRecord() != null ? result.getScanRecord().getDeviceName() : null;
                    if (name == null) {
                        try { name = d.getName(); } catch (SecurityException ignored) { /* no name */ }
                    }
                    addDevice(d.getAddress(), name, "ble", d.getBondState() == BluetoothDevice.BOND_BONDED, result.getRssi());
                }
            };
            ScanSettings settings = new ScanSettings.Builder().setScanMode(ScanSettings.SCAN_MODE_LOW_LATENCY).build();
            try {
                scanner.startScan(null, settings, bleScan);
            } catch (SecurityException e) {
                bleScan = null;
            }
        }

        classicReceiver = new BroadcastReceiver() {
            @Override
            public void onReceive(Context context, Intent intent) {
                if (!BluetoothDevice.ACTION_FOUND.equals(intent.getAction())) return;
                BluetoothDevice d = intent.getParcelableExtra(BluetoothDevice.EXTRA_DEVICE);
                if (d == null || d.getType() == BluetoothDevice.DEVICE_TYPE_LE) return;
                short rssi = intent.getShortExtra(BluetoothDevice.EXTRA_RSSI, Short.MIN_VALUE);
                String name = intent.getStringExtra(BluetoothDevice.EXTRA_NAME);
                if (name == null) {
                    try { name = d.getName(); } catch (SecurityException ignored) { /* no name */ }
                }
                addDevice(d.getAddress(), name, "classic", d.getBondState() == BluetoothDevice.BOND_BONDED,
                    rssi == Short.MIN_VALUE ? null : (int) rssi);
            }
        };
        ContextCompat.registerReceiver(getContext(), classicReceiver,
            new IntentFilter(BluetoothDevice.ACTION_FOUND), ContextCompat.RECEIVER_NOT_EXPORTED);
        try {
            a.startDiscovery();
        } catch (SecurityException ignored) { /* LE results still come in */ }

        main.postDelayed(this::finishScan, seconds * 1000L);
    }

    @PluginMethod
    public void stopScanning(PluginCall call) {
        finishScan();
        call.resolve();
    }

    private synchronized void addDevice(String id, String name, String type, boolean paired, Integer rssi) {
        String key = type + ":" + id;
        JSObject existing = found.get(key);
        if (existing != null) {
            if ((existing.getString("name") == null || existing.getString("name").isEmpty()) && name != null) existing.put("name", name);
            if (rssi != null) existing.put("rssi", rssi);
            return;
        }
        JSObject d = new JSObject();
        d.put("id", id);
        d.put("name", name == null ? "" : name);
        d.put("type", type);
        d.put("paired", paired);
        if (rssi != null) d.put("rssi", rssi);
        found.put(key, d);
        notifyListeners("device", d);
    }

    private synchronized void finishScan() {
        stopScan();
        if (scanCall == null) return;
        JSArray list = new JSArray();
        for (JSObject d : found.values()) list.put(d);
        JSObject r = new JSObject();
        r.put("devices", list);
        scanCall.resolve(r);
        scanCall = null;
    }

    @SuppressLint("MissingPermission")
    private void stopScan() {
        main.removeCallbacksAndMessages(null);
        BluetoothAdapter a = adapter();
        if (bleScan != null && a != null && a.getBluetoothLeScanner() != null) {
            try { a.getBluetoothLeScanner().stopScan(bleScan); } catch (Exception ignored) { /* already stopped */ }
        }
        bleScan = null;
        if (classicReceiver != null) {
            try { getContext().unregisterReceiver(classicReceiver); } catch (Exception ignored) { /* not registered */ }
            classicReceiver = null;
        }
        if (a != null) {
            try { a.cancelDiscovery(); } catch (Exception ignored) { /* no permission or not running */ }
        }
    }

    /**
     * Connect. Options: {type: "ble" | "classic", id: address} or
     * {type: "wifi", host, port}. Resolves {name}.
     */
    @PluginMethod
    public void connect(PluginCall call) {
        String type = call.getString("type", "");
        closeLink();
        finishScan();
        DongleLink next;
        if ("wifi".equals(type)) {
            next = new WifiLink(getContext(), call.getString("host", "192.168.0.10"), call.getInt("port", 35000), this);
        } else {
            if (!hasAccess()) {
                call.reject("Bluetooth permission not granted", "NO_PERMISSION");
                return;
            }
            BluetoothAdapter a = adapter();
            String id = call.getString("id");
            if (a == null || id == null || !BluetoothAdapter.checkBluetoothAddress(id)) {
                call.reject("Unknown device", "BAD_DEVICE");
                return;
            }
            BluetoothDevice d = a.getRemoteDevice(id);
            if ("ble".equals(type)) next = new BleLink(getContext(), d, this);
            else if ("classic".equals(type)) next = new ClassicLink(a, d, this);
            else {
                call.reject("Unknown connection type", "BAD_TYPE");
                return;
            }
        }
        synchronized (this) {
            link = next;
        }
        next.open(new DongleLink.Result() {
            @Override public void ok(String name) {
                JSObject r = new JSObject();
                r.put("name", name);
                call.resolve(r);
            }
            @Override public void fail(String message) {
                synchronized (ObdLinkPlugin.this) {
                    if (link == next) link = null;
                }
                next.close();
                call.reject(message, "CONNECT_FAILED");
            }
        });
    }

    /** Send text (a command plus "\r") to the dongle. */
    @PluginMethod
    public void write(PluginCall call) {
        DongleLink l;
        synchronized (this) {
            l = link;
        }
        String text = call.getString("text");
        if (l == null) {
            call.reject("Dongle not connected", "NOT_CONNECTED");
            return;
        }
        if (text == null) {
            call.reject("Nothing to send", "BAD_ARGS");
            return;
        }
        l.write(text, new DongleLink.Result() {
            @Override public void ok(String ignored) { call.resolve(); }
            @Override public void fail(String message) { call.reject(message, "WRITE_FAILED"); }
        });
    }

    @PluginMethod
    public void disconnect(PluginCall call) {
        closeLink();
        call.resolve();
    }

    private void closeLink() {
        DongleLink l;
        synchronized (this) {
            l = link;
            link = null;
        }
        if (l != null) l.close();
    }

    /**
     * Save or send a text export (trip CSV, module list, capability report)
     * through Android's share sheet: Files, Drive, email, chat apps.
     */
    @PluginMethod
    public void shareText(PluginCall call) {
        String text = call.getString("text");
        String filename = call.getString("filename", "carsense.txt").replaceAll("[^A-Za-z0-9._-]", "_");
        String type = call.getString("type", "text/plain");
        if (text == null) {
            call.reject("Nothing to share", "BAD_ARGS");
            return;
        }
        try {
            File dir = new File(getContext().getCacheDir(), "exports");
            if (!dir.isDirectory() && !dir.mkdirs()) throw new IOException("Couldn't create the exports folder");
            File file = new File(dir, filename);
            try (FileOutputStream out = new FileOutputStream(file)) {
                out.write(text.getBytes(StandardCharsets.UTF_8));
            }
            Uri uri = FileProvider.getUriForFile(getContext(), getContext().getPackageName() + ".fileprovider", file);
            Intent send = new Intent(Intent.ACTION_SEND);
            send.setType(type);
            send.putExtra(Intent.EXTRA_STREAM, uri);
            send.putExtra(Intent.EXTRA_SUBJECT, filename);
            send.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
            Intent chooser = Intent.createChooser(send, "Save or send " + filename);
            chooser.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
            getActivity().startActivity(chooser);
            call.resolve();
        } catch (Exception e) {
            call.reject("Couldn't share the file: " + e.getMessage(), "SHARE_FAILED");
        }
    }

    // DongleLink.Listener
    @Override
    public void onText(DongleLink from, String text) {
        synchronized (this) {
            if (from != link) return;
        }
        JSObject d = new JSObject();
        d.put("text", text);
        notifyListeners("data", d);
    }

    @Override
    public void onClosed(DongleLink from, String reason) {
        synchronized (this) {
            if (from != link) return;
            link = null;
        }
        JSObject d = new JSObject();
        d.put("reason", reason);
        notifyListeners("disconnected", d);
    }

    @Override
    protected void handleOnDestroy() {
        stopScan();
        closeLink();
    }
}
