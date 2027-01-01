package com.drivelog.app

import android.Manifest
import android.annotation.SuppressLint
import android.bluetooth.BluetoothManager
import android.content.BroadcastReceiver
import android.content.ContentValues
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.Environment
import android.os.PowerManager
import android.provider.MediaStore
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
import java.io.File
import java.net.HttpURLConnection
import java.net.URL
import java.net.URLEncoder
import java.util.concurrent.Executors
import kotlin.math.*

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
            addAction(DriveTrackingService.BROADCAST_PLACE_ALERT_DETECTED)
            addAction(DriveTrackingService.BROADCAST_PLACE_ALERT_TAPPED)
            addAction(DriveNotificationListener.BROADCAST_HIPASS_DETECTED)
            addAction(DriveNotificationListener.BROADCAST_OPEN_ACTION)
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
                    DriveNotificationListener.BROADCAST_HIPASS_DETECTED -> {
                        val raw = intent.getStringExtra(DriveNotificationListener.EXTRA_HIPASS_JSON)
                        if (!raw.isNullOrBlank()) {
                            notifyListeners("hipassDetected", JSObject().put("item", JSObject(raw)))
                        }
                    }
                    DriveTrackingService.BROADCAST_PLACE_ALERT_DETECTED -> {
                        val raw = intent.getStringExtra(DriveTrackingService.EXTRA_PLACE_ALERT_JSON)
                        if (!raw.isNullOrBlank()) {
                            notifyListeners("placeAlertDetected", JSObject(raw))
                        }
                    }
                    DriveTrackingService.BROADCAST_PLACE_ALERT_TAPPED -> {
                        notifyListeners("placeAlertTapped", JSObject())
                    }
                    DriveNotificationListener.BROADCAST_OPEN_ACTION -> {
                        // 신한카드 간편 모바일 명세서 알림 탭: 웹이 consumePendingOpenAction으로 소비한다
                        notifyListeners("openActionTapped", JSObject())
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
        val notificationListener = isNotificationListenerGranted(ctx)

        val ret = JSObject().apply {
            put("fineLocation", fineLocation)
            put("backgroundLocation", bgLocation)
            put("bluetoothConnect", btConnect)
            put("postNotifications", postNotifications)
            put("batteryOptimizationIgnored", batteryOptimizationIgnored)
            put("notificationListener", notificationListener)
            put("sdkInt", Build.VERSION.SDK_INT)
        }
        call.resolve(ret)
    }

    private fun isNotificationListenerGranted(ctx: Context): Boolean {
        val enabled = Settings.Secure.getString(ctx.contentResolver, "enabled_notification_listeners") ?: ""
        return enabled.contains(ctx.packageName)
    }

    @PluginMethod
    fun openNotificationListenerSettings(call: PluginCall) {
        val act = activity
        if (act == null) {
            call.reject("Activity unavailable")
            return
        }
        try {
            act.startActivity(Intent(Settings.ACTION_NOTIFICATION_LISTENER_SETTINGS))
            call.resolve(JSObject().put("opened", true))
        } catch (e: Exception) {
            call.reject("Failed to open settings: ${e.message}")
        }
    }

    @PluginMethod
    fun getPendingHipassLogs(call: PluginCall) {
        val arr = DrivePrefs.loadPendingHipass(context)
        call.resolve(JSObject().put("items", JSArray(arr.toString())))
    }

    @PluginMethod
    fun acknowledgePendingHipassLogs(call: PluginCall) {
        val idsArray = call.getArray("ids")
        val ids = mutableSetOf<String>()
        if (idsArray != null) {
            for (i in 0 until idsArray.length()) {
                val id = idsArray.optString(i, "")
                if (id.isNotBlank()) ids.add(id)
            }
        }
        DrivePrefs.removePendingHipassByIds(context, ids)
        call.resolve(JSObject().put("removed", ids.size))
    }

    // ===== 주유소·정비소·세차장 정차 알림: 웹 설정/쿨다운 공유 + 알림 탭 대기열 =====
    @PluginMethod
    fun setFuelStationAlertEnabled(call: PluginCall) {
        val enabled = call.getBoolean("enabled") ?: true
        DrivePrefs.setFuelStationAlertEnabled(context, enabled)
        call.resolve(JSObject().put("enabled", enabled))
    }

    @PluginMethod
    fun getPlaceAlertState(call: PluginCall) {
        call.resolve(JSObject().apply {
            put("lastTs", DrivePrefs.getLastPlaceAlertTs(context))
            put("lastType", DrivePrefs.getLastPlaceAlertType(context))
            put("lastName", DrivePrefs.getLastPlaceAlertName(context))
            put("cooldownMs", DrivePrefs.PLACE_ALERT_COOLDOWN_MS)
        })
    }

    @PluginMethod
    fun markPlacePromptShown(call: PluginCall) {
        val type = call.getString("type") ?: "fuel"
        val name = call.getString("name") ?: ""
        val ts = call.getDouble("ts")?.toLong() ?: System.currentTimeMillis()
        DrivePrefs.recordPlaceAlertShown(context, type, name, ts)
        call.resolve(JSObject().put("ok", true))
    }

    @PluginMethod
    fun consumePendingPlaceAlert(call: PluginCall) {
        val out = JSObject()
        val alert = DrivePrefs.loadPendingPlaceAlert(context)
        if (alert != null) {
            DrivePrefs.clearPendingPlaceAlert(context)
            out.put("alert", JSObject(alert.toString()))
        }
        call.resolve(out)
    }

    /**
     * 신한카드 간편 모바일 명세서 알림 탭으로 전달된 대기 액션(open_tab/open_action)을 돌려주고 비운다.
     * 구 APK에는 없는 메서드라 웹은 typeof 체크 후에만 호출한다 (v1.0.47).
     */
    @PluginMethod
    fun consumePendingOpenAction(call: PluginCall) {
        val out = JSObject()
        val pending = DrivePrefs.loadPendingOpenAction(context)
        if (pending != null) {
            DrivePrefs.clearPendingOpenAction(context)
            out.put("action", JSObject(pending.toString()))
        }
        call.resolve(out)
    }

    /**
     * 웹의 케어 알림 목록(주요 소모품 ≥85%, 소소한 소모품 ≥85%, 직접 등록 알림 D-7 이내)을 받아
     * SharedPreferences 에 저장하고, 신규 임박·기한 초과 진입 시 즉시 1회 알림 + 매일 오전 9시경 점검을 예약한다 (v1.0.49).
     */
    @PluginMethod
    fun syncCareNotifications(call: PluginCall) {
        val alertsArray = call.getArray("alerts")
        val enabled = call.getBoolean("enabled") ?: true
        val normalized = JSONArray()
        if (alertsArray != null) {
            for (i in 0 until alertsArray.length()) {
                val obj = alertsArray.optJSONObject(i) ?: continue
                val id = obj.optString("id", "").trim()
                if (id.isBlank()) continue
                val dueStatus = if (obj.optString("dueStatus", "") == CareReminderHelper.DUE_OVERDUE) {
                    CareReminderHelper.DUE_OVERDUE
                } else {
                    CareReminderHelper.DUE_SOON
                }
                normalized.put(JSONObject().apply {
                    put("id", id)
                    put("kind", obj.optString("kind", ""))
                    put("title", obj.optString("title", ""))
                    put("body", obj.optString("body", ""))
                    put("dueStatus", dueStatus)
                    put("priority", obj.optInt("priority", 0))
                })
            }
        }
        try {
            CareReminderHelper.handleSync(context, normalized.toString(), enabled)
        } catch (_: Exception) {
        }
        call.resolve(JSObject().apply {
            put("synced", normalized.length())
            put("enabled", enabled)
        })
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

    // 주행 일시정지/재개: 같은 주행 세션을 유지한 채 GPS 수집·시간만 멈춘다 (v1.0.46)
    @PluginMethod
    fun setDrivePaused(call: PluginCall) {
        val paused = call.getBoolean("paused") ?: true
        if (!DriveTrackingService.isRunning) {
            call.resolve(JSObject().apply {
                put("paused", false)
                put("applied", false)
            })
            return
        }
        val intent = Intent(context, DriveTrackingService::class.java).apply {
            action = if (paused) DriveTrackingService.ACTION_PAUSE else DriveTrackingService.ACTION_RESUME
        }
        try {
            context.startService(intent)
            call.resolve(JSObject().apply {
                put("paused", paused)
                put("applied", true)
            })
        } catch (e: Exception) {
            call.reject("Failed to change drive pause state: ${e.message}")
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

    @PluginMethod
    fun updateWidgetStats(call: PluginCall) {
        val todayKm = call.getDouble("todayKm") ?: 0.0
        val weekKm = call.getDouble("weekKm") ?: 0.0
        val monthKm = call.getDouble("monthKm") ?: 0.0
        val todayKey = call.getString("todayKey") ?: DrivePrefs.currentDateKey()
        val weekKey = call.getString("weekKey") ?: DrivePrefs.currentWeekKey()
        val monthKey = call.getString("monthKey") ?: DrivePrefs.currentMonthKey()

        DrivePrefs.saveWidgetStats(
            context = context,
            todayKm = todayKm,
            weekKm = weekKm,
            monthKm = monthKm,
            todayKey = todayKey,
            weekKey = weekKey,
            monthKey = monthKey
        )
        DriveWidgetProvider.updateAll(context)
        call.resolve(JSObject().put("updated", true))
    }

    @PluginMethod
    fun fetchOpinetGasPrice(call: PluginCall) {
        val lat = call.getDouble("lat")
        val lng = call.getDouble("lng")
        val apiKey = call.getString("apiKey")?.trim() ?: ""
        val targetName = call.getString("stationName")?.trim() ?: ""

        if (lat == null || lng == null || apiKey.isBlank()) {
            call.resolve(JSObject().put("price", 0))
            return
        }

        Executors.newSingleThreadExecutor().execute {
            try {
                val (kx, ky) = wgs84ToKatec(lat, lng)
                val urlStr = "https://www.opinet.co.kr/api/aroundAll.do" +
                    "?code=${URLEncoder.encode(apiKey, "UTF-8")}" +
                    "&x=${kx.roundToInt()}&y=${ky.roundToInt()}" +
                    "&radius=300&sort=2&prodcd=B027&out=json"
                val conn = (URL(urlStr).openConnection() as HttpURLConnection).apply {
                    requestMethod = "GET"
                    connectTimeout = 5000
                    readTimeout = 5000
                }
                val body = conn.inputStream.bufferedReader(Charsets.UTF_8).use { it.readText() }
                conn.disconnect()

                val root = JSONObject(body)
                val oilArr = root.optJSONObject("RESULT")?.optJSONArray("OIL")
                if (oilArr == null || oilArr.length() == 0) {
                    call.resolve(JSObject().put("price", 0))
                    return@execute
                }

                var bestObj = oilArr.getJSONObject(0)
                if (targetName.isNotBlank()) {
                    val normTarget = targetName.replace(" ", "").lowercase()
                    for (i in 0 until oilArr.length()) {
                        val obj = oilArr.getJSONObject(i)
                        val osNm = obj.optString("OS_NM", "").replace(" ", "").lowercase()
                        if (osNm.isNotBlank() && (osNm.contains(normTarget) || normTarget.contains(osNm))) {
                            bestObj = obj
                            break
                        }
                    }
                }

                val price = bestObj.optInt("PRICE", 0)
                val osNm = bestObj.optString("OS_NM", "")
                call.resolve(JSObject().apply {
                    put("price", price)
                    put("stationName", osNm)
                })
            } catch (_: Exception) {
                call.resolve(JSObject().put("price", 0))
            }
        }
    }

    private fun wgs84ToKatec(latDeg: Double, lngDeg: Double): Pair<Double, Double> {
        val d2r = PI / 180.0
        val lat = latDeg * d2r
        val lon = lngDeg * d2r

        // 1. WGS84 -> Geocentric XYZ
        val aW = 6378137.0
        val fW = 1.0 / 298.257223563
        val e2W = 2 * fW - fW * fW
        val sinLat = sin(lat)
        val cosLat = cos(lat)
        val nW = aW / sqrt(1.0 - e2W * sinLat * sinLat)
        val xW = nW * cosLat * cos(lon)
        val yW = nW * cosLat * sin(lon)
        val zW = nW * (1.0 - e2W) * sinLat

        // 2. Inverse Bursa-Wolf to Bessel 1841 (negated towgs84: -115.80, 474.99, 674.11, 1.16, -2.31, -1.63, 6.43)
        val dx = 115.80
        val dy = -474.99
        val dz = -674.11
        val s = -6.43e-6
        val rx = -1.16 * d2r / 3600.0
        val ry = 2.31 * d2r / 3600.0
        val rz = 1.63 * d2r / 3600.0

        val xB = dx + (1.0 + s) * (xW + rz * yW - ry * zW)
        val yB = dy + (1.0 + s) * (-rz * xW + yW + rx * zW)
        val zB = dz + (1.0 + s) * (ry * xW - rx * yW + zW)

        // 3. Bessel 1841 XYZ -> Geodetic
        val aB = 6377397.155
        val fB = 1.0 / 299.1528128
        val e2B = 2 * fB - fB * fB
        val p = sqrt(xB * xB + yB * yB)
        var phi = atan2(zB, p * (1.0 - e2B))
        repeat(5) {
            val sp = sin(phi)
            val nB = aB / sqrt(1.0 - e2B * sp * sp)
            phi = atan2(zB + e2B * nB * sp, p)
        }
        val lam = atan2(yB, xB)

        // 4. Transverse Mercator (KATEC: lon0=128, lat0=38, k0=0.9999, x0=400000, y0=600000)
        val lon0 = 128.0 * d2r
        val lat0 = 38.0 * d2r
        val k0 = 0.9999
        val ep2 = e2B / (1.0 - e2B)

        fun meridionalArc(ph: Double): Double {
            val e4 = e2B * e2B
            val e6 = e4 * e2B
            return aB * (
                (1.0 - e2B / 4.0 - 3.0 * e4 / 64.0 - 5.0 * e6 / 256.0) * ph -
                (3.0 * e2B / 8.0 + 3.0 * e4 / 32.0 + 45.0 * e6 / 1024.0) * sin(2.0 * ph) +
                (15.0 * e4 / 256.0 + 45.0 * e6 / 1024.0) * sin(4.0 * ph) -
                (35.0 * e6 / 3072.0) * sin(6.0 * ph)
            )
        }

        val sp = sin(phi)
        val cp = cos(phi)
        val tp = tan(phi)
        val nu = aB / sqrt(1.0 - e2B * sp * sp)
        val t = tp * tp
        val c = ep2 * cp * cp
        val bigA = cp * (lam - lon0)
        val m = meridionalArc(phi)
        val m0 = meridionalArc(lat0)

        val easting = 400000.0 + k0 * nu * (
            bigA + (1.0 - t + c) * bigA.pow(3) / 6.0 +
            (5.0 - 18.0 * t + t * t + 72.0 * c - 58.0 * ep2) * bigA.pow(5) / 120.0
        )
        val northing = 600000.0 + k0 * (
            m - m0 + nu * tp * (
                bigA * bigA / 2.0 +
                (5.0 - t + 9.0 * c + 4.0 * c * c) * bigA.pow(4) / 24.0 +
                (61.0 - 58.0 * t + t * t + 600.0 * c - 330.0 * ep2) * bigA.pow(6) / 720.0
            )
        )
        return Pair(easting, northing)
    }

    /* ============================================================
       v1.0.51(versionCode 17) — 매월 1일 자동 백업: Download/DriveLog/ 고정 파일명 덮어쓰기
       · 웹이 saveBackupOverwrite({ folder, fileName, content }) 를 1회 호출
       · Android 10+ (API 29+): MediaStore.Downloads 에서 같은 RELATIVE_PATH·DISPLAY_NAME 기존 사본을 먼저 삭제한 뒤
         IS_PENDING 으로 새로 생성 → "(1)", "(2)" 사본 없이 항상 최신 1벌만 유지
       · Android 9 이하: 공용 Downloads/DriveLog 직접 덮어쓰기(권한 없으면 앱 전용 폴더로 폴백)
       ============================================================ */
    @PluginMethod
    fun saveBackupOverwrite(call: PluginCall) {
        val folder = sanitizeBackupFolder(call.getString("folder") ?: "DriveLog")
        val fileName = sanitizeBackupFileName(call.getString("fileName") ?: "drivelog-latest-backup.json")
        val content = call.getString("content") ?: ""
        val bytes = content.toByteArray(Charsets.UTF_8)
        val ok = try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                val relPath = Environment.DIRECTORY_DOWNLOADS + "/" + folder + "/"
                // 1) 같은 이름의 기존 항목(이 앱이 만든 것) 제거 → 덮어쓰기
                try {
                    val sel = MediaStore.Downloads.RELATIVE_PATH + " = ? AND " + MediaStore.Downloads.DISPLAY_NAME + " = ?"
                    context.contentResolver.delete(MediaStore.Downloads.EXTERNAL_CONTENT_URI, sel, arrayOf(relPath, fileName))
                } catch (_: Exception) {}
                val values = ContentValues().apply {
                    put(MediaStore.Downloads.DISPLAY_NAME, fileName)
                    put(MediaStore.Downloads.MIME_TYPE, "application/json")
                    put(MediaStore.Downloads.RELATIVE_PATH, relPath)
                    put(MediaStore.Downloads.IS_PENDING, 1)
                }
                val uri = context.contentResolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values)
                if (uri == null) {
                    false
                } else {
                    val written = try {
                        context.contentResolver.openOutputStream(uri)?.use { out ->
                            out.write(bytes)
                            out.flush()
                            true
                        } ?: false
                    } catch (_: Exception) { false }
                    if (written) {
                        val done = ContentValues().apply { put(MediaStore.Downloads.IS_PENDING, 0) }
                        try { context.contentResolver.update(uri, done, null, null) } catch (_: Exception) {}
                    } else {
                        try { context.contentResolver.delete(uri, null, null) } catch (_: Exception) {}
                    }
                    written
                }
            } else {
                val granted = hasPerm(android.Manifest.permission.WRITE_EXTERNAL_STORAGE)
                @Suppress("DEPRECATION")
                val baseDir = if (granted) Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS)
                    else (context.getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS) ?: context.filesDir)
                val dir = File(baseDir, folder)
                if (!dir.exists()) dir.mkdirs()
                val dest = File(dir, fileName)
                dest.outputStream().use { out -> out.write(bytes) }
                true
            }
        } catch (_: Exception) {
            false
        }
        call.resolve(JSObject().apply {
            put("ok", ok)
            put("folder", folder)
            put("fileName", fileName)
            put("path", "Download/$folder/$fileName")
            put("bytes", bytes.size)
        })
    }

    private fun sanitizeBackupFolder(folder: String): String {
        val cleaned = folder.trim().replace(Regex("[^A-Za-z0-9_-]"), "")
        return cleaned.ifBlank { "DriveLog" }
    }

    private fun sanitizeBackupFileName(fileName: String): String {
        val cleaned = fileName.trim().replace(Regex("[\\\\/:*?\"<>|]"), "_")
        return cleaned.ifBlank { "drivelog-latest-backup.json" }
    }

    private fun hasPerm(permission: String): Boolean =
        ContextCompat.checkSelfPermission(context, permission) == PackageManager.PERMISSION_GRANTED
}
