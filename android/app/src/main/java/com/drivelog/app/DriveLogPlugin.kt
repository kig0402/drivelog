package com.drivelog.app

import android.Manifest
import android.annotation.SuppressLint
import android.bluetooth.BluetoothManager
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.PowerManager
import android.provider.Settings
import androidx.core.app.ActivityCompat
import androidx.core.content.ContextCompat
import com.getcapacitor.JSArray
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin
import org.json.JSONArray
import org.json.JSONObject

@CapacitorPlugin(name = "DriveLogNative")
class DriveLogPlugin : Plugin() {

    companion object {
        private const val REQ_CODE_BASE_PERMS = 5101
        private const val REQ_CODE_BG_LOCATION = 5102
    }

    private var serviceEventReceiver: BroadcastReceiver? = null

    override fun load() {
        super.load()
        registerServiceReceiver()
    }

    override fun handleOnDestroy() {
        super.handleOnDestroy()
        try {
            serviceEventReceiver?.let { context.unregisterReceiver(it) }
        } catch (_: Exception) {
        }
        serviceEventReceiver = null
    }

    private fun registerServiceReceiver() {
        if (serviceEventReceiver != null) return
        val filter = IntentFilter().apply {
            addAction(DriveTrackingService.BROADCAST_TRIP_FINISHED)
            addAction(DriveTrackingService.BROADCAST_LIVE_UPDATE)
        }
        serviceEventReceiver = object : BroadcastReceiver() {
            override fun onReceive(ctx: Context?, intent: Intent?) {
                when (intent?.action) {
                    DriveTrackingService.BROADCAST_TRIP_FINISHED -> {
                        val raw = intent.getStringExtra(DriveTrackingService.EXTRA_TRIP_JSON)
                        val payload = JSObject()
                        if (!raw.isNullOrBlank()) {
                            payload.put("trip", JSObject(raw))
                        }
                        notifyListeners("tripFinished", payload)
                    }
                    DriveTrackingService.BROADCAST_LIVE_UPDATE -> {
                        val snap = DriveTrackingService.getLiveSnapshot()
                        notifyListeners("liveUpdate", JSObject(snap.toString()))
                    }
                }
            }
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            context.registerReceiver(serviceEventReceiver, filter, Context.RECEIVER_NOT_EXPORTED)
        } else {
            context.registerReceiver(serviceEventReceiver, filter)
        }
    }

    @PluginMethod
    fun checkPermissionsStatus(call: PluginCall) {
        val ctx = context
        val fineLocation = hasPerm(Manifest.permission.ACCESS_FINE_LOCATION)
        val bgLocation = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            hasPerm(Manifest.permission.ACCESS_BACKGROUND_LOCATION)
        } else true
        val btConnect = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            hasPerm(Manifest.permission.BLUETOOTH_CONNECT)
        } else true
        val postNotifications = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            hasPerm(Manifest.permission.POST_NOTIFICATIONS)
        } else true

        val pm = ctx.getSystemService(Context.POWER_SERVICE) as PowerManager
        val batteryOptimizationIgnored = pm.isIgnoringBatteryOptimizations(ctx.packageName)

        val ret = JSObject().apply {
            put("fineLocation", fineLocation)
            put("backgroundLocation", bgLocation)
            put("bluetoothConnect", btConnect)
            put("postNotifications", postNotifications)
            put("batteryOptimizationIgnored", batteryOptimizationIgnored)
            put("sdkInt", Build.VERSION.SDK_INT)
        }
        call.resolve(ret)
    }

    @PluginMethod
    fun requestRequiredPermissions(call: PluginCall) {
        val act = activity
        if (act == null) {
            call.reject("Activity unavailable")
            return
        }
        val missing = mutableListOf<String>()
        if (!hasPerm(Manifest.permission.ACCESS_FINE_LOCATION)) {
            missing.add(Manifest.permission.ACCESS_FINE_LOCATION)
            missing.add(Manifest.permission.ACCESS_COARSE_LOCATION)
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S && !hasPerm(Manifest.permission.BLUETOOTH_CONNECT)) {
            missing.add(Manifest.permission.BLUETOOTH_CONNECT)
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU && !hasPerm(Manifest.permission.POST_NOTIFICATIONS)) {
            missing.add(Manifest.permission.POST_NOTIFICATIONS)
        }

        if (missing.isNotEmpty()) {
            ActivityCompat.requestPermissions(act, missing.toTypedArray(), REQ_CODE_BASE_PERMS)
        }
        call.resolve(JSObject().put("requestedCount", missing.size))
    }

    @PluginMethod
    fun requestBackgroundLocationPermission(call: PluginCall) {
        val act = activity
        if (act == null) {
            call.reject("Activity unavailable")
            return
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            if (!hasPerm(Manifest.permission.ACCESS_FINE_LOCATION)) {
                call.resolve(JSObject().put("status", "need_fine_first"))
                return
            }
            if (!hasPerm(Manifest.permission.ACCESS_BACKGROUND_LOCATION)) {
                ActivityCompat.requestPermissions(
                    act,
                    arrayOf(Manifest.permission.ACCESS_BACKGROUND_LOCATION),
                    REQ_CODE_BG_LOCATION
                )
                call.resolve(JSObject().put("status", "requested"))
                return
            }
        }
        call.resolve(JSObject().put("status", "granted"))
    }

    @SuppressLint("BatteryLife")
    @PluginMethod
    fun requestBatteryOptimizationExemption(call: PluginCall) {
        val ctx = context
        try {
            val intent = Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS).apply {
                data = Uri.parse("package:${ctx.packageName}")
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            }
            ctx.startActivity(intent)
            call.resolve(JSObject().put("opened", true))
        } catch (_: Exception) {
            try {
                val fallback = Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS).apply {
                    addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                }
                ctx.startActivity(fallback)
                call.resolve(JSObject().put("opened", true))
            } catch (e: Exception) {
                call.reject("Cannot open battery optimization settings: ${e.message}")
            }
        }
    }

    @PluginMethod
    fun openAppSettings(call: PluginCall) {
        try {
            val intent = Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS).apply {
                data = Uri.parse("package:${context.packageName}")
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            }
            context.startActivity(intent)
            call.resolve(JSObject().put("opened", true))
        } catch (e: Exception) {
            call.reject("Cannot open app settings: ${e.message}")
        }
    }

    @PluginMethod
    fun getPairedBluetoothDevices(call: PluginCall) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S && !hasPerm(Manifest.permission.BLUETOOTH_CONNECT)) {
            call.reject("BLUETOOTH_CONNECT permission required")
            return
        }
        val bm = context.getSystemService(Context.BLUETOOTH_SERVICE) as? BluetoothManager
        val adapter = bm?.adapter
        if (adapter == null) {
            call.resolve(JSObject().put("devices", JSArray()).put("bluetoothSupported", false))
            return
        }
        val devicesArr = JSArray()
        try {
            val bonded = adapter.bondedDevices ?: emptySet()
            bonded.sortedBy { it.name ?: it.address }.forEach { dev ->
                devicesArr.put(JSObject().apply {
                    put("name", dev.name ?: "이름 없는 기기")
                    put("address", dev.address ?: "")
                })
            }
        } catch (e: SecurityException) {
            call.reject("Bluetooth security exception: ${e.message}")
            return
        }
        call.resolve(JSObject().apply {
            put("devices", devicesArr)
            put("bluetoothSupported", true)
            put("bluetoothEnabled", adapter.isEnabled)
        })
    }

    @PluginMethod
    fun setTargetCarBluetooth(call: PluginCall) {
        val address = call.getString("address") ?: ""
        val name = call.getString("name") ?: ""
        if (address.isBlank()) {
            DrivePrefs.clearTargetCarBluetooth(context)
        } else {
            DrivePrefs.setTargetCarBluetooth(context, address, name)
        }
        call.resolve(JSObject().apply {
            put("address", DrivePrefs.getTargetBtAddress(context))
            put("name", DrivePrefs.getTargetBtName(context))
        })
    }

    @PluginMethod
    fun getTargetCarBluetooth(call: PluginCall) {
        call.resolve(JSObject().apply {
            put("address", DrivePrefs.getTargetBtAddress(context))
            put("name", DrivePrefs.getTargetBtName(context))
            put("autoEnabled", DrivePrefs.isAutoTrackingEnabled(context))
        })
    }

    @PluginMethod
    fun setAutoTrackingEnabled(call: PluginCall) {
        val enabled = call.getBoolean("enabled") ?: true
        DrivePrefs.setAutoTrackingEnabled(context, enabled)
        call.resolve(JSObject().put("autoEnabled", enabled))
    }

    @PluginMethod
    fun startManualDrive(call: PluginCall) {
        if (!hasPerm(Manifest.permission.ACCESS_FINE_LOCATION)) {
            call.reject("ACCESS_FINE_LOCATION permission required")
            return
        }
        val intent = Intent(context, DriveTrackingService::class.java).apply {
            action = DriveTrackingService.ACTION_START_MANUAL
            putExtra(DriveTrackingService.EXTRA_SOURCE, "manual")
            putExtra(DriveTrackingService.EXTRA_BT_NAME, DrivePrefs.getTargetBtName(context))
        }
        try {
            ContextCompat.startForegroundService(context, intent)
            call.resolve(JSObject().put("started", true))
        } catch (e: Exception) {
            call.reject("Failed to start tracking service: ${e.message}")
        }
    }

    @PluginMethod
    fun stopManualDrive(call: PluginCall) {
        val intent = Intent(context, DriveTrackingService::class.java).apply {
            action = DriveTrackingService.ACTION_STOP_AND_SAVE
        }
        try {
            context.startService(intent)
            call.resolve(JSObject().put("stopping", true))
        } catch (e: Exception) {
            call.reject("Failed to stop tracking service: ${e.message}")
        }
    }

    @PluginMethod
    fun getTrackingStatus(call: PluginCall) {
        val snap = DriveTrackingService.getLiveSnapshot()
        call.resolve(JSObject(snap.toString()))
    }

    @PluginMethod
    fun getPendingTrips(call: PluginCall) {
        val arr = DrivePrefs.loadPendingTrips(context)
        val out = JSObject().put("trips", JSArray(arr.toString()))
        call.resolve(out)
    }

    @PluginMethod
    fun acknowledgePendingTrips(call: PluginCall) {
        val idsArray = call.getArray("ids")
        val ids = mutableSetOf<String>()
        if (idsArray != null) {
            for (i in 0 until idsArray.length()) {
                val id = idsArray.optString(i, "")
                if (id.isNotBlank()) ids.add(id)
            }
        }
        DrivePrefs.removePendingTripsByIds(context, ids)
        call.resolve(JSObject().put("removed", ids.size))
    }

    @PluginMethod
    fun syncFirebaseCredentials(call: PluginCall) {
        val uid = call.getString("uid") ?: ""
        val refreshToken = call.getString("refreshToken") ?: ""
        val apiKey = call.getString("apiKey") ?: ""
        val projectId = call.getString("projectId") ?: ""
        if (uid.isBlank() || refreshToken.isBlank()) {
            DrivePrefs.clearFirebaseCredentials(context)
        } else {
            DrivePrefs.saveFirebaseCredentials(context, uid, refreshToken, apiKey, projectId)
        }
        call.resolve(JSObject().put("saved", uid.isNotBlank() && refreshToken.isNotBlank()))
    }

    @PluginMethod
    fun setSystemBarTheme(call: PluginCall) {
        val isDark = call.getBoolean("isDark") ?: false
        val act = activity
        if (act is MainActivity) {
            act.applySystemBarAppearance(isDark)
        }
        call.resolve(JSObject().put("isDark", isDark))
    }

    private fun hasPerm(permission: String): Boolean =
        ContextCompat.checkSelfPermission(context, permission) == PackageManager.PERMISSION_GRANTED
}
