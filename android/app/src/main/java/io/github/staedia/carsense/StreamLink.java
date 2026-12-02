// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Staedia
package io.github.staedia.carsense;

import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * Shared code for links that are a byte stream (classic Bluetooth serial and
 * Wi-Fi TCP): connect on a background thread, read on another, write in order.
 */
abstract class StreamLink implements DongleLink {
    protected final Listener listener;
    private final ExecutorService writer = Executors.newSingleThreadExecutor();
    private volatile OutputStream out;
    private volatile boolean closed;

    StreamLink(Listener listener) {
        this.listener = listener;
    }

    /** Open the connection (runs on a background thread). Returns the dongle's name. */
    protected abstract String connect() throws IOException;

    protected abstract InputStream input() throws IOException;

    protected abstract OutputStream output() throws IOException;

    /** Close the underlying socket. */
    protected abstract void shutdown();

    @Override
    public void open(Result result) {
        new Thread(() -> {
            String name;
            InputStream in;
            try {
                name = connect();
                in = input();
                out = output();
            } catch (IOException | SecurityException e) {
                shutdown();
                result.fail(friendly(e));
                return;
            }
            if (closed) {
                shutdown();
                result.fail("Cancelled");
                return;
            }
            result.ok(name);
            readLoop(in);
        }, "obd-link").start();
    }

    /** Turn low-level errors into something a driver can act on. */
    protected String friendly(Exception e) {
        String m = e.getMessage();
        return m == null || m.isEmpty() ? "Couldn't connect to the dongle" : m;
    }

    private void readLoop(InputStream in) {
        byte[] buf = new byte[1024];
        String reason = "Dongle disconnected";
        try {
            int n;
            while (!closed && (n = in.read(buf)) != -1) {
                if (n > 0) listener.onText(this, new String(buf, 0, n, StandardCharsets.ISO_8859_1));
            }
        } catch (IOException e) {
            reason = "Connection lost";
        }
        if (!closed) {
            close();
            listener.onClosed(this, reason);
        }
    }

    @Override
    public void write(String text, Result result) {
        if (closed || out == null) {
            result.fail("Dongle not connected");
            return;
        }
        writer.execute(() -> {
            try {
                out.write(text.getBytes(StandardCharsets.ISO_8859_1));
                out.flush();
                result.ok(null);
            } catch (IOException e) {
                result.fail("Couldn't send to the dongle");
            }
        });
    }

    @Override
    public void close() {
        if (closed) return;
        closed = true;
        writer.shutdownNow();
        shutdown();
    }
}
