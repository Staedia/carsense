// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Staedia
package io.github.staedia.carsense;

import android.content.Context;
import android.net.ConnectivityManager;
import android.net.Network;
import android.net.NetworkCapabilities;

import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.InetSocketAddress;
import java.net.Socket;

/**
 * Wi-Fi dongles: the phone joins the dongle's own Wi-Fi network, then talks
 * to it over TCP (usually 192.168.0.10, port 35000). That network has no
 * internet, so the socket is bound to Wi-Fi explicitly; otherwise Android may
 * send it over mobile data instead.
 */
class WifiLink extends StreamLink {
    private final Context context;
    private final String host;
    private final int port;
    private volatile Socket socket;

    WifiLink(Context context, String host, int port, Listener listener) {
        super(listener);
        this.context = context.getApplicationContext();
        this.host = host;
        this.port = port;
    }

    private Network wifiNetwork() {
        ConnectivityManager cm = (ConnectivityManager) context.getSystemService(Context.CONNECTIVITY_SERVICE);
        if (cm == null) return null;
        for (Network n : cm.getAllNetworks()) {
            NetworkCapabilities caps = cm.getNetworkCapabilities(n);
            if (caps != null && caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI)) return n;
        }
        return null;
    }

    @Override
    protected String connect() throws IOException {
        Network wifi = wifiNetwork();
        if (wifi == null) throw new IOException("Connect your phone to the dongle's Wi-Fi network first (in your phone's Wi-Fi settings), then try again.");
        Socket s = wifi.getSocketFactory().createSocket();
        socket = s;
        try {
            s.connect(new InetSocketAddress(host, port), 6000);
            s.setTcpNoDelay(true);
        } catch (IOException e) {
            throw new IOException("Couldn't reach the dongle at " + host + ":" + port + ". Check your phone is on the dongle's Wi-Fi and the ignition is on.", e);
        }
        return "Wi-Fi dongle";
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
        Socket s = socket;
        if (s == null) return;
        try { s.close(); } catch (IOException ignored) { /* already closed */ }
    }
}
