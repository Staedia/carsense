// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Staedia
package io.github.staedia.carsense;

import android.annotation.SuppressLint;
import android.bluetooth.BluetoothAdapter;
import android.bluetooth.BluetoothDevice;
import android.bluetooth.BluetoothSocket;

import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.lang.reflect.Method;
import java.util.UUID;

/** Classic Bluetooth dongles: the serial port profile (SPP), like most cheap ELM327s. */
@SuppressLint("MissingPermission")
class ClassicLink extends StreamLink {
    private static final UUID SPP = UUID.fromString("00001101-0000-1000-8000-00805F9B34FB");
    private final BluetoothAdapter adapter;
    private final BluetoothDevice device;
    private volatile BluetoothSocket socket;

    ClassicLink(BluetoothAdapter adapter, BluetoothDevice device, Listener listener) {
        super(listener);
        this.adapter = adapter;
        this.device = device;
    }

    @Override
    protected String connect() throws IOException {
        try { adapter.cancelDiscovery(); } catch (SecurityException ignored) { /* not scanning */ }
        IOException last = null;
        // Try the standard secure socket, then insecure, then the fixed channel
        // some clones need. The first that connects wins.
        for (int attempt = 0; attempt < 3; attempt++) {
            BluetoothSocket s = null;
            try {
                if (attempt == 0) s = device.createRfcommSocketToServiceRecord(SPP);
                else if (attempt == 1) s = device.createInsecureRfcommSocketToServiceRecord(SPP);
                else {
                    Method m = device.getClass().getMethod("createRfcommSocket", int.class);
                    s = (BluetoothSocket) m.invoke(device, 1);
                }
                socket = s;
                s.connect();
                String name = device.getName();
                return name == null || name.isEmpty() ? "OBD dongle" : name;
            } catch (IOException e) {
                last = e;
                closeQuietly(s);
            } catch (ReflectiveOperationException | RuntimeException e) {
                closeQuietly(s);
                if (e instanceof SecurityException) throw (SecurityException) e;
            }
        }
        throw new IOException("Couldn't connect. Check the dongle is plugged in, the ignition is on, and it's paired in your phone's Bluetooth settings.", last);
    }

    private static void closeQuietly(BluetoothSocket s) {
        if (s == null) return;
        try { s.close(); } catch (IOException ignored) { /* already closed */ }
    }

    @Override
    protected InputStream input() throws IOException {
        return socket.getInputStream();
    }

    @Override
    protected OutputStream output() throws IOException {
        return socket.getOutputStream();
    }

    @Override
    protected void shutdown() {
        closeQuietly(socket);
    }
}
