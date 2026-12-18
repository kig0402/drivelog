package com.drivelog.app

import android.os.Bundle
import com.getcapacitor.BridgeActivity

class MainActivity : BridgeActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        // Register custom Capacitor plugin BEFORE super.onCreate
        registerPlugin(DriveLogPlugin::class.java)
        super.onCreate(savedInstanceState)
    }
}
