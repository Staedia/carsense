// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Staedia
package io.github.staedia.carsense;

import android.os.Bundle;

import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(ObdLinkPlugin.class);
        super.onCreate(savedInstanceState);
    }
}
