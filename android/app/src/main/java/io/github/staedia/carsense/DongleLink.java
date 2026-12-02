// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Staedia
package io.github.staedia.carsense;

/** One connection to a dongle. Text in, text out; no OBD logic here. */
interface DongleLink {
    interface Result {
        void ok(String value);
        void fail(String message);
    }

    interface Listener {
        void onText(DongleLink from, String text);
        void onClosed(DongleLink from, String reason);
    }

    /** Connect; calls result.ok(name) or result.fail(message) exactly once. */
    void open(Result result);

    /** Send text; calls result once it has gone out (or failed). */
    void write(String text, Result result);

    /** Disconnect. Safe to call more than once. */
    void close();
}
