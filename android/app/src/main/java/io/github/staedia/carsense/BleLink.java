// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Staedia
package io.github.staedia.carsense;

import android.annotation.SuppressLint;
import android.bluetooth.BluetoothDevice;
import android.bluetooth.BluetoothGatt;
import android.bluetooth.BluetoothGattCallback;
import android.bluetooth.BluetoothGattCharacteristic;
import android.bluetooth.BluetoothGattDescriptor;
import android.bluetooth.BluetoothGattService;
import android.bluetooth.BluetoothProfile;
import android.bluetooth.BluetoothStatusCodes;
import android.content.Context;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;

import java.nio.charset.StandardCharsets;
import java.util.ArrayDeque;
import java.util.Arrays;
import java.util.Deque;
import java.util.List;
import java.util.UUID;

/**
 * Bluetooth LE dongles (Vgate iCar Pro BLE, Veepeak, vLinker, OBDLink CX and
 * most BLE ELM327 clones). They expose a serial-like service: one
 * characteristic notifies the dongle's replies, another takes commands.
 * Uses the same services as the web version (app/js/core/transport-ble.js).
 */
@SuppressLint("MissingPermission")
class BleLink implements DongleLink {
    private static final UUID[] KNOWN_SERVICES = {
        uuid16(0xfff0), // Veepeak, many ELM327 BLE clones
        uuid16(0xffe0), // HM-10 style clones
        uuid16(0x18f0), // vLinker / some Vgate models
        UUID.fromString("e7810a71-73ae-499d-8c15-faa9aef0c3f2"), // Vgate iCar Pro BLE and others
    };
    private static final UUID CCCD = uuid16(0x2902);
    private static final int CHUNK = 20; // safe BLE packet size without negotiating a bigger one
    private static final int CONNECT_TIMEOUT_MS = 15000;

    private final Context context;
    private final BluetoothDevice device;
    private final Listener listener;
    private final Handler main = new Handler(Looper.getMainLooper());

    private BluetoothGatt gatt;
    private BluetoothGattCharacteristic writeChar;
    private int writeType;
    private Result openResult;
    private boolean opened;
    private boolean closed;
    private int retries = 1; // Android's "GATT error 133" often clears on a second try

    // One write at a time: chunks of the current command, then the next command.
    private final Deque<Pending> writes = new ArrayDeque<>();
    private boolean writing;

    private static final class Pending {
        final Deque<byte[]> chunks = new ArrayDeque<>();
        final Result result;
        Pending(byte[] bytes, Result result) {
            for (int i = 0; i < bytes.length; i += CHUNK) chunks.add(Arrays.copyOfRange(bytes, i, Math.min(bytes.length, i + CHUNK)));
            this.result = result;
        }
    }

    BleLink(Context context, BluetoothDevice device, Listener listener) {
        this.context = context.getApplicationContext();
        this.device = device;
        this.listener = listener;
    }

    private static UUID uuid16(int short16) {
        return UUID.fromString(String.format("%08x-0000-1000-8000-00805f9b34fb", short16));
    }

    @Override
    public synchronized void open(Result result) {
        openResult = result;
        startGatt();
        main.postDelayed(() -> failOpen("The dongle didn't answer. Check it's plugged in and the ignition is on."), CONNECT_TIMEOUT_MS);
    }

    private synchronized void startGatt() {
        gatt = device.connectGatt(context, false, callback, BluetoothDevice.TRANSPORT_LE);
    }

    private synchronized void failOpen(String message) {
        if (opened || openResult == null) return;
        Result r = openResult;
        openResult = null;
        close();
        r.fail(message);
    }

    private synchronized void succeedOpen() {
        if (opened || openResult == null) return;
        opened = true;
        main.removeCallbacksAndMessages(null);
        String name = null;
        try { name = device.getName(); } catch (SecurityException ignored) { /* no name */ }
        Result r = openResult;
        openResult = null;
        r.ok(name == null || name.isEmpty() ? "OBD dongle" : name);
    }

    private final BluetoothGattCallback callback = new BluetoothGattCallback() {
        @Override
        public void onConnectionStateChange(BluetoothGatt g, int status, int newState) {
            synchronized (BleLink.this) {
                if (closed) return;
                if (newState == BluetoothProfile.STATE_CONNECTED && status == BluetoothGatt.GATT_SUCCESS) {
                    g.discoverServices();
                    return;
                }
                if (newState != BluetoothProfile.STATE_DISCONNECTED) return;
                g.close();
                if (!opened) {
                    if (retries-- > 0) {
                        main.postDelayed(BleLink.this::retry, 600);
                    } else {
                        failOpen("Couldn't connect to the dongle (Bluetooth error " + status + "). Unplug it for a few seconds, plug it back in and try again.");
                    }
                    return;
                }
                closed = true;
                failWrites("Dongle disconnected");
            }
            listener.onClosed(BleLink.this, "Dongle disconnected");
        }

        @Override
        public void onServicesDiscovered(BluetoothGatt g, int status) {
            if (status != BluetoothGatt.GATT_SUCCESS) {
                failOpen("Connected, but couldn't read the dongle's services.");
                return;
            }
            BluetoothGattCharacteristic[] pair = findSerial(g);
            if (pair == null) {
                failOpen("Connected, but this device doesn't look like an OBD dongle (no serial service found).");
                return;
            }
            BluetoothGattCharacteristic notify = pair[0];
            synchronized (BleLink.this) {
                writeChar = pair[1];
                writeType = (writeChar.getProperties() & BluetoothGattCharacteristic.PROPERTY_WRITE_NO_RESPONSE) != 0
                    ? BluetoothGattCharacteristic.WRITE_TYPE_NO_RESPONSE
                    : BluetoothGattCharacteristic.WRITE_TYPE_DEFAULT;
            }
            g.setCharacteristicNotification(notify, true);
            BluetoothGattDescriptor cccd = notify.getDescriptor(CCCD);
            if (cccd == null) {
                succeedOpen(); // some clones notify without a descriptor
                return;
            }
            byte[] value = (notify.getProperties() & BluetoothGattCharacteristic.PROPERTY_NOTIFY) != 0
                ? BluetoothGattDescriptor.ENABLE_NOTIFICATION_VALUE
                : BluetoothGattDescriptor.ENABLE_INDICATION_VALUE;
            boolean started;
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                started = g.writeDescriptor(cccd, value) == BluetoothStatusCodes.SUCCESS;
            } else {
                cccd.setValue(value);
                started = g.writeDescriptor(cccd);
            }
            if (!started) failOpen("Connected, but couldn't start receiving from the dongle.");
        }

        @Override
        public void onDescriptorWrite(BluetoothGatt g, BluetoothGattDescriptor d, int status) {
            if (status == BluetoothGatt.GATT_SUCCESS) succeedOpen();
            else failOpen("Connected, but couldn't start receiving from the dongle.");
        }

        @Override
        public void onCharacteristicChanged(BluetoothGatt g, BluetoothGattCharacteristic c, byte[] value) {
            received(value);
        }

        @Override
        @SuppressWarnings("deprecation")
        public void onCharacteristicChanged(BluetoothGatt g, BluetoothGattCharacteristic c) {
            // Before Android 13 only this version is called.
            if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) received(c.getValue());
        }

        @Override
        public void onCharacteristicWrite(BluetoothGatt g, BluetoothGattCharacteristic c, int status) {
            synchronized (BleLink.this) {
                writing = false;
                Pending p = writes.peekFirst();
                if (p == null) return;
                if (status != BluetoothGatt.GATT_SUCCESS) {
                    writes.pollFirst();
                    p.result.fail("Couldn't send to the dongle");
                } else if (p.chunks.isEmpty()) {
                    writes.pollFirst();
                    p.result.ok(null);
                }
                pump();
            }
        }
    };

    private synchronized void retry() {
        if (closed || opened) return;
        startGatt();
    }

    private void received(byte[] value) {
        if (value == null || value.length == 0) return;
        listener.onText(this, new String(value, StandardCharsets.ISO_8859_1));
    }

    /** The notify and write characteristics of the dongle's serial service. */
    private static BluetoothGattCharacteristic[] findSerial(BluetoothGatt g) {
        for (UUID id : KNOWN_SERVICES) {
            BluetoothGattService s = g.getService(id);
            BluetoothGattCharacteristic[] pair = s == null ? null : serialPair(s.getCharacteristics());
            if (pair != null) return pair;
        }
        return null;
    }

    private static BluetoothGattCharacteristic[] serialPair(List<BluetoothGattCharacteristic> chars) {
        BluetoothGattCharacteristic notify = null;
        BluetoothGattCharacteristic write = null;
        for (BluetoothGattCharacteristic c : chars) {
            int p = c.getProperties();
            if (notify == null && (p & (BluetoothGattCharacteristic.PROPERTY_NOTIFY | BluetoothGattCharacteristic.PROPERTY_INDICATE)) != 0) notify = c;
            if (write == null && (p & (BluetoothGattCharacteristic.PROPERTY_WRITE | BluetoothGattCharacteristic.PROPERTY_WRITE_NO_RESPONSE)) != 0) write = c;
        }
        return notify != null && write != null ? new BluetoothGattCharacteristic[] { notify, write } : null;
    }

    @Override
    public synchronized void write(String text, Result result) {
        if (closed || !opened || writeChar == null) {
            result.fail("Dongle not connected");
            return;
        }
        writes.add(new Pending(text.getBytes(StandardCharsets.ISO_8859_1), result));
        pump();
    }

    /** Send the next chunk if nothing is in flight. Call with the lock held. */
    private void pump() {
        if (writing || closed) return;
        Pending p = writes.peekFirst();
        if (p == null) return;
        byte[] chunk = p.chunks.pollFirst();
        if (chunk == null) {
            writes.pollFirst();
            p.result.ok(null);
            pump();
            return;
        }
        boolean started;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            started = gatt.writeCharacteristic(writeChar, chunk, writeType) == BluetoothStatusCodes.SUCCESS;
        } else {
            writeChar.setWriteType(writeType);
            writeChar.setValue(chunk);
            started = gatt.writeCharacteristic(writeChar);
        }
        if (!started) {
            writes.pollFirst();
            p.result.fail("Couldn't send to the dongle");
            pump();
            return;
        }
        writing = true;
    }

    private void failWrites(String message) {
        Pending p;
        while ((p = writes.pollFirst()) != null) p.result.fail(message);
        writing = false;
    }

    @Override
    public synchronized void close() {
        if (closed && gatt == null) return;
        closed = true;
        main.removeCallbacksAndMessages(null);
        failWrites("Dongle disconnected");
        if (gatt != null) {
            try {
                gatt.disconnect();
                gatt.close();
            } catch (Exception ignored) { /* already closed */ }
            gatt = null;
        }
    }
}
