package com.drivelog.app

import android.Manifest
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.content.pm.ServiceInfo
import android.location.Location
import android.location.LocationListener
import android.location.LocationManager
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.PowerManager
import android.util.Log
import androidx.core.app.NotificationCompat
import androidx.core.content.ContextCompat
import com.google.android.gms.location.FusedLocationProviderClient
import com.google.android.gms.location.LocationCallback
import com.google.android.gms.location.LocationRequest
import com.google.android.gms.location.LocationResult
import com.google.android.gms.location.LocationServices
import com.google.android.gms.location.Priority
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch
import org.json.JSONArray
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL
import java.net.URLEncoder
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.UUID
import kotlin.math.atan2
import kotlin.math.cos
import kotlin.math.max
import kotlin.math.sin
import kotlin.math.sqrt

class DriveTrackingService : Service() {

    companion object {
        private const val TAG = "DriveTrackingService"
        private const val CHANNEL_ID = "drivelog_tracking_channel"
        private const val NOTIF_ID = 41025
        private const val PLACE_CHANNEL_ID = "drivelog_place_alert"
        private const val PLACE_NOTIF_ID = 41026

        const val ACTION_START_AUTO = "com.drivelog.app.ACTION_START_AUTO"
        const val ACTION_START_MANUAL = "com.drivelog.app.ACTION_START_MANUAL"
        const val ACTION_STOP_AND_SAVE = "com.drivelog.app.ACTION_STOP_AND_SAVE"
        const val ACTION_PAUSE = "com.drivelog.app.ACTION_PAUSE"
        const val ACTION_RESUME = "com.drivelog.app.ACTION_RESUME"

        const val BROADCAST_TRIP_FINISHED = "com.drivelog.app.TRIP_FINISHED"
        const val BROADCAST_LIVE_UPDATE = "com.drivelog.app.LIVE_UPDATE"
        const val BROADCAST_PLACE_ALERT_DETECTED = "com.drivelog.app.PLACE_ALERT_DETECTED"
        const val BROADCAST_PLACE_ALERT_TAPPED = "com.drivelog.app.PLACE_ALERT_TAPPED"

        const val EXTRA_SOURCE = "source"
        const val EXTRA_BT_NAME = "bt_name"
        const val EXTRA_TRIP_JSON = "trip_json"
        const val EXTRA_PLACE_ALERT_JSON = "place_alert_json"
        const val EXTRA_PLACE_TYPE = "place_type"
        const val EXTRA_PLACE_NAME = "place_name"
        const val EXTRA_PLACE_DATE = "place_date"
        const val EXTRA_PLACE_TS = "place_ts"
        const val EXTRA_PLACE_LAT = "place_lat"
        const val EXTRA_PLACE_LNG = "place_lng"

        // 주유소·정비소·세차장 정차 감지 (docs/app.js handleGasStationStopCheck 와 동일 규칙)
        private const val PLACE_STOP_MIN_MS = 60_000L
        private const val PLACE_LOOKUP_INTERVAL_MS = 15_000L
        private const val MAINT_LOOKUP_INTERVAL_MS = 15_000L
        private const val PLACE_STOP_RADIUS_M = 35.0
        private const val MAINT_SEARCH_RADIUS_M = 70
        private const val FUEL_SEARCH_RADIUS_M = 65
        private const val WASH_SEARCH_RADIUS_M = 70
        private const val KAKAO_JS_KEY = "4a6dc55940b1c74c884a858edc905a68"
        private const val KAKAO_ORIGIN = "https://kig0402.github.io"

        // Collection-stage GPS noise filtering thresholds (tuned for driving)
        private const val MAX_ACCURACY_METERS = 25.0f
        private const val MIN_SPEED_MPS = 0.83f       // ~3.0 km/h (filter stationary/crawl drift)
        private const val MAX_SPEED_MPS = 55.6f       // ~200 km/h (filter GPS teleports/spikes)
        private const val MIN_DISTANCE_METERS = 6.0   // minimum movement between accepted points
        private const val STATIONARY_OVERRIDE_M = 18.0 // accept if moved >=18m even if speed field is 0

        // v1.0.50: 일시정지 중 자동 재개(20km/h 이상) 감지용 가벼운 위치 수신
        private const val PAUSE_WATCH_INTERVAL_MS = 3000L
        private const val PAUSE_WATCH_MIN_INTERVAL_MS = 2000L
        private const val PAUSE_WATCH_MIN_DISTANCE_M = 5f
        private const val AUTO_RESUMED_NOTICE_MS = 10_000L
        private const val AUTO_RESUMED_FLAG_TTL_MS = 15_000L

        @Volatile
        var isRunning: Boolean = false
            private set

        @Volatile
        var currentTripId: String = ""
            private set

        @Volatile
        var currentStartTimeMs: Long = 0L
            private set

        @Volatile
        var currentDistanceMeters: Double = 0.0
            private set

        @Volatile
        var currentSpeedKmh: Double = 0.0
            private set

        @Volatile
        var currentMaxSpeedKmh: Double = 0.0
            private set

        @Volatile
        var currentSource: String = "manual"
            private set

        @Volatile
        var currentBtName: String = ""
            private set

        // 일시정지 상태: 일시정지 중에는 GPS 수집·이동거리·경로 포인트·정차 감지를 멈추고
        // 주행 시간에서도 일시정지 구간을 제외한다(pausedMsTotal + 현재 진행 중인 일시정지).
        @Volatile
        var isPaused: Boolean = false
            private set

        @Volatile
        var pausedMsTotal: Long = 0L
            private set

        @Volatile
        var pausedAtMs: Long = 0L
            private set

        // v1.0.50: 자동 재개 직후의 스냅샷에만 autoResumed=true를 한 번 실어 보낸다.
        // 웹은 이 값을 보고 토스트를 띄우며, 한 번 읽히면 사라진다(재진입·지연 토스트 방지).
        @Volatile
        var lastAutoResumedAtMs: Long = 0L
            private set

        @Volatile
        private var autoResumedPending: Boolean = false

        private fun markAutoResumed(nowMs: Long) {
            autoResumedPending = true
            lastAutoResumedAtMs = nowMs
        }

        private fun resetAutoResumedState() {
            autoResumedPending = false
            lastAutoResumedAtMs = 0L
        }

        private fun consumeAutoResumedPending(nowMs: Long): Boolean {
            val pending = autoResumedPending
            autoResumedPending = false
            if (!pending) return false
            return (nowMs - lastAutoResumedAtMs) <= AUTO_RESUMED_FLAG_TTL_MS
        }

        private fun elapsedMsAt(nowMs: Long): Long {
            if (!isRunning || currentStartTimeMs <= 0L) return 0L
            val effectiveEnd = if (isPaused && pausedAtMs > 0L) pausedAtMs else nowMs
            return (effectiveEnd - currentStartTimeMs - pausedMsTotal).coerceAtLeast(0L)
        }

        private fun pausedMsAt(nowMs: Long): Long {
            val ongoing = if (isPaused && pausedAtMs > 0L) (nowMs - pausedAtMs).coerceAtLeast(0L) else 0L
            return pausedMsTotal + ongoing
        }

        private val pointsLock = Any()
        private val livePoints = mutableListOf<DoubleArray>() // [lat, lng, tsMs, speedKmh, accuracyM]

        fun getLiveSnapshot(): JSONObject {
            val ptsArr = JSONArray()
            synchronized(pointsLock) {
                // Return up to last 400 points for live preview
                val step = max(1, livePoints.size / 400)
                var i = 0
                while (i < livePoints.size) {
                    val p = livePoints[i]
                    ptsArr.put(JSONArray().apply {
                        put(p[0])
                        put(p[1])
                    })
                    i += step
                }
            }
            val nowMs = System.currentTimeMillis()
            val elapsedSec = elapsedMsAt(nowMs) / 1000L
            return JSONObject().apply {
                put("active", isRunning)
                put("paused", isPaused)
                put("pausedMs", pausedMsAt(nowMs))
                put("autoResumed", consumeAutoResumedPending(nowMs))
                put("lastAutoResumedAtMs", lastAutoResumedAtMs)
                put("tripId", currentTripId)
                put("startTimeMs", currentStartTimeMs)
                put("elapsedSec", elapsedSec)
                put("distanceKm", (currentDistanceMeters / 1000.0))
                put("currentSpeedKmh", currentSpeedKmh)
                put("maxSpeedKmh", currentMaxSpeedKmh)
                put("pointCount", synchronized(pointsLock) { livePoints.size })
                put("source", currentSource)
                put("btDeviceName", currentBtName)
                put("points", ptsArr)
            }
        }
    }

    private val serviceScope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private val mainHandler = Handler(Looper.getMainLooper())

    private var fusedClient: FusedLocationProviderClient? = null
    private var locationCallback: LocationCallback? = null
    private var fallbackLocationManager: LocationManager? = null
    private var fallbackListener: LocationListener? = null
    // v1.0.50: 일시정지 중 자동 재개 감지용(주행 기록에는 누적하지 않음)
    private var pausedLocationCallback: LocationCallback? = null
    private var pausedFallbackListener: LocationListener? = null
    private val autoResumeDetector = AutoResumeDetector()
    private var autoResumedNoticeUntilMs: Long = 0L
    private var wakeLock: PowerManager.WakeLock? = null

    private var lastAcceptedLocation: Location? = null
    private var rawPointCount: Int = 0
    private var checkpointCounter: Int = 0

    // 주유소·정비소·세차장 정차 감지 상태
    private data class PlaceAnchor(val lat: Double, val lng: Double, val sinceMs: Long)
    private var placeStopAnchor: PlaceAnchor? = null
    private var lastFixLocation: Location? = null
    private var lastMaintLookupMs: Long = 0L
    private var lastPlaceLookupMs: Long = 0L
    private var maintLookupInFlight: Boolean = false
    private var placeLookupInFlight: Boolean = false

    private val notifTicker = object : Runnable {
        override fun run() {
            if (!isRunning) return
            // 정차 중에는 GPS 콜백이 뜸해도 3초마다 마지막 좌표로 1분 정차(또는 정비소 즉시 감지)를 확인한다.
            // 일시정지 중에는 정차 감지도 멈춘다.
            if (!isPaused) {
                lastFixLocation?.let { try { maybeDetectPlaceStop(it, System.currentTimeMillis()) } catch (_: Exception) {} }
            }
            updateNotification()
            sendLiveUpdateBroadcast()
            mainHandler.postDelayed(this, 3000L)
        }
    }

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onCreate() {
        super.onCreate()
        createNotificationChannel()
        fusedClient = LocationServices.getFusedLocationProviderClient(this)
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        val action = intent?.action

        if (action == ACTION_STOP_AND_SAVE) {
            stopAndSaveTrip()
            return START_NOT_STICKY
        }

        if (action == ACTION_PAUSE || action == ACTION_RESUME) {
            if (!isRunning) {
                stopSelf()
                return START_NOT_STICKY
            }
            if (action == ACTION_PAUSE) pauseTracking() else resumeTracking()
            return START_STICKY
        }

        if (action == ACTION_START_AUTO || action == ACTION_START_MANUAL) {
            if (!isRunning) {
                val src = intent.getStringExtra(EXTRA_SOURCE)
                    ?: if (action == ACTION_START_AUTO) "bluetooth" else "manual"
                val bt = intent.getStringExtra(EXTRA_BT_NAME)
                    ?: DrivePrefs.getTargetBtName(this)
                startNewTrip(src, bt)
            } else {
                Log.d(TAG, "Service already tracking; ignoring duplicate start.")
                startForegroundSafe()
            }
            return START_STICKY
        }

        // System restarted START_STICKY service with null intent -> restore checkpoint if active
        if (intent == null && DrivePrefs.isTrackingActive(this)) {
            restoreFromCheckpointAndResume()
            return START_STICKY
        }

        stopSelf()
        return START_NOT_STICKY
    }

    private fun startNewTrip(source: String, btName: String) {
        currentTripId = "trip-${System.currentTimeMillis()}-${UUID.randomUUID().toString().take(6)}"
        currentStartTimeMs = System.currentTimeMillis()
        currentDistanceMeters = 0.0
        currentSpeedKmh = 0.0
        currentMaxSpeedKmh = 0.0
        currentSource = source
        currentBtName = btName
        isPaused = false
        pausedMsTotal = 0L
        pausedAtMs = 0L
        lastAcceptedLocation = null
        rawPointCount = 0
        checkpointCounter = 0
        placeStopAnchor = null
        lastFixLocation = null
        lastMaintLookupMs = 0L
        lastPlaceLookupMs = 0L
        autoResumeDetector.reset()
        autoResumedNoticeUntilMs = 0L
        resetAutoResumedState()

        synchronized(pointsLock) {
            livePoints.clear()
        }

        isRunning = true
        DrivePrefs.setTrackingActive(this, true)
        acquireWakeLock()
        startForegroundSafe()
        startLocationUpdates()
        saveCheckpoint()

        mainHandler.removeCallbacks(notifTicker)
        mainHandler.postDelayed(notifTicker, 3000L)
        sendLiveUpdateBroadcast()
        Log.i(TAG, "Started drive tracking id=$currentTripId source=$source bt=$btName")
    }

    private fun restoreFromCheckpointAndResume() {
        val cp = DrivePrefs.loadActiveTripCheckpoint(this)
        if (cp == null) {
            DrivePrefs.setTrackingActive(this, false)
            stopSelf()
            return
        }
        currentTripId = cp.optString("id", "trip-${System.currentTimeMillis()}")
        currentStartTimeMs = cp.optLong("startTimeMs", System.currentTimeMillis())
        currentDistanceMeters = cp.optDouble("distanceM", 0.0)
        currentMaxSpeedKmh = cp.optDouble("maxSpeedKmh", 0.0)
        currentSource = cp.optString("source", "bluetooth")
        currentBtName = cp.optString("btDeviceName", "")
        rawPointCount = cp.optInt("rawPointCount", 0)
        pausedMsTotal = cp.optLong("pausedMsTotal", 0L)
        isPaused = cp.optBoolean("paused", false)
        pausedAtMs = if (isPaused) cp.optLong("pausedAtMs", System.currentTimeMillis()) else 0L

        synchronized(pointsLock) {
            livePoints.clear()
            val arr = cp.optJSONArray("points")
            if (arr != null) {
                for (i in 0 until arr.length()) {
                    val p = arr.optJSONArray(i) ?: continue
                    if (p.length() >= 2) {
                        livePoints.add(
                            doubleArrayOf(
                                p.optDouble(0),
                                p.optDouble(1),
                                p.optDouble(2, currentStartTimeMs.toDouble()),
                                p.optDouble(3, 0.0),
                                p.optDouble(4, 10.0)
                            )
                        )
                    }
                }
            }
        }

        isRunning = true
        acquireWakeLock()
        startForegroundSafe()
        if (isPaused) startPausedResumeWatch() else startLocationUpdates()
        mainHandler.removeCallbacks(notifTicker)
        mainHandler.postDelayed(notifTicker, 3000L)
        Log.i(TAG, "Restored START_STICKY drive tracking id=$currentTripId points=${livePoints.size} paused=$isPaused")
    }

    private fun startForegroundSafe() {
        val notif = buildNotification()
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            startForeground(NOTIF_ID, notif, ServiceInfo.FOREGROUND_SERVICE_TYPE_LOCATION)
        } else {
            startForeground(NOTIF_ID, notif)
        }
    }

    private fun startLocationUpdates() {
        // 자동 재개 감지용으로 돌던 일시정지 감시 콜백이 남아 있으면 정리한다.
        removePausedWatchers()
        val hasFine = ContextCompat.checkSelfPermission(
            this,
            Manifest.permission.ACCESS_FINE_LOCATION
        ) == PackageManager.PERMISSION_GRANTED
        if (!hasFine) {
            Log.e(TAG, "ACCESS_FINE_LOCATION not granted; cannot request GPS updates.")
            return
        }

        val request = LocationRequest.Builder(Priority.PRIORITY_HIGH_ACCURACY, 2000L)
            .setMinUpdateIntervalMillis(1000L)
            .setMinUpdateDistanceMeters(3f)
            .setWaitForAccurateLocation(false)
            .build()

        locationCallback = object : LocationCallback() {
            override fun onLocationResult(result: LocationResult) {
                for (loc in result.locations) {
                    onNewLocation(loc)
                }
            }
        }

        try {
            fusedClient?.requestLocationUpdates(request, locationCallback!!, Looper.getMainLooper())
        } catch (e: Exception) {
            Log.w(TAG, "FusedLocationProvider failed (${e.message}), using LocationManager fallback")
            startFallbackLocationManager()
        }
    }

    /**
     * v1.0.50 — 일시정지 중 자동 재개 감지용 가벼운 위치 수신.
     * 일시정지 중 받은 좌표는 거리·경로 포인트·타이머에 절대 누적하지 않고,
     * 20km/h 이상 주행이 연속으로 확인될 때만 자동으로 재개한다.
     */
    private fun startPausedResumeWatch() {
        stopLocationUpdates()
        if (!isRunning || !isPaused) return
        val hasFine = ContextCompat.checkSelfPermission(
            this,
            Manifest.permission.ACCESS_FINE_LOCATION
        ) == PackageManager.PERMISSION_GRANTED
        if (!hasFine) {
            Log.e(TAG, "ACCESS_FINE_LOCATION not granted; cannot watch speed for auto resume.")
            return
        }
        autoResumeDetector.reset()
        val request = LocationRequest.Builder(Priority.PRIORITY_HIGH_ACCURACY, PAUSE_WATCH_INTERVAL_MS)
            .setMinUpdateIntervalMillis(PAUSE_WATCH_MIN_INTERVAL_MS)
            .setMinUpdateDistanceMeters(PAUSE_WATCH_MIN_DISTANCE_M)
            .setWaitForAccurateLocation(false)
            .build()
        val cb = object : LocationCallback() {
            override fun onLocationResult(result: LocationResult) {
                for (loc in result.locations) {
                    onPausedLocation(loc)
                }
            }
        }
        pausedLocationCallback = cb
        try {
            fusedClient?.requestLocationUpdates(request, cb, Looper.getMainLooper())
        } catch (e: Exception) {
            Log.w(TAG, "Paused auto-resume watch failed (${e.message}), using LocationManager fallback")
            pausedLocationCallback = null
            startFallbackLocationManager(pausedWatch = true)
        }
    }

    private fun startFallbackLocationManager(pausedWatch: Boolean = false) {
        try {
            val lm = getSystemService(Context.LOCATION_SERVICE) as LocationManager
            fallbackLocationManager = lm
            val listener = object : LocationListener {
                override fun onLocationChanged(location: Location) {
                    if (pausedWatch) onPausedLocation(location) else onNewLocation(location)
                }
                @Deprecated("Deprecated in Java")
                override fun onStatusChanged(provider: String?, status: Int, extras: Bundle?) {}
            }
            if (pausedWatch) {
                pausedFallbackListener = listener
                lm.requestLocationUpdates(
                    LocationManager.GPS_PROVIDER,
                    PAUSE_WATCH_INTERVAL_MS,
                    PAUSE_WATCH_MIN_DISTANCE_M,
                    listener,
                    Looper.getMainLooper()
                )
            } else {
                fallbackListener = listener
                lm.requestLocationUpdates(LocationManager.GPS_PROVIDER, 2000L, 3f, listener, Looper.getMainLooper())
            }
        } catch (e: Exception) {
            Log.e(TAG, "LocationManager fallback failed: ${e.message}")
        }
    }

    private fun removePausedWatchers() {
        try {
            pausedLocationCallback?.let { fusedClient?.removeLocationUpdates(it) }
        } catch (_: Exception) {
        }
        pausedLocationCallback = null
        try {
            pausedFallbackListener?.let { fallbackLocationManager?.removeUpdates(it) }
        } catch (_: Exception) {
        }
        pausedFallbackListener = null
    }

    /**
     * 일시정지 중 위치 콜백: 자동 재개 판정에만 쓰고 주행 기록에는 아무것도 누적하지 않는다.
     * 20km/h 이상이 연속으로 확인되면 그 좌표를 새 기준점으로 삼아 자동 재개한다.
     */
    private fun onPausedLocation(loc: Location) {
        if (!isRunning || !isPaused) return
        val tsMs = if (loc.time > 0) loc.time else System.currentTimeMillis()
        // 일시정지 시작 이전에 잡힌 늦은 좌표는 판정에 쓰지 않는다.
        if (pausedAtMs > 0L && tsMs < pausedAtMs - 1000L) return
        val fix = AutoResumeDetector.Fix(
            lat = loc.latitude,
            lng = loc.longitude,
            timeMs = tsMs,
            hasSpeed = loc.hasSpeed(),
            speedMps = if (loc.hasSpeed()) loc.speed else 0f,
            hasAccuracy = loc.hasAccuracy(),
            accuracyMeters = if (loc.hasAccuracy()) loc.accuracy else 0f
        )
        val decision = autoResumeDetector.offer(fix)
        if (decision == AutoResumeDetector.Decision.TRIGGER) {
            val speedKmh = autoResumeDetector.lastSpeedKmh
            Log.i(
                TAG,
                "Auto-resume triggered: speed=${"%.1f".format(speedKmh)}km/h accuracy=${"%.1f".format(loc.accuracy)}m"
            )
            resumeTracking(auto = true, resumeLocation = loc, resumeSpeedKmh = speedKmh)
        }
    }

    private fun onNewLocation(loc: Location) {
        if (!isRunning || isPaused) return
        rawPointCount++

        // 1. Accuracy filter: ignore inaccurate GPS readings (> 25m)
        if (loc.hasAccuracy() && loc.accuracy > MAX_ACCURACY_METERS) {
            return
        }

        // 네이티브 백그라운드 정차 감지(주유소·정비소·세차장) — 앱이 꺼져 있어도 동작
        lastFixLocation = loc
        try {
            maybeDetectPlaceStop(loc, System.currentTimeMillis())
        } catch (_: Exception) {
        }

        val tsMs = if (loc.time > 0) loc.time else System.currentTimeMillis()
        val prev = lastAcceptedLocation

        if (prev == null) {
            // Accept first accurate fix as origin
            val speedKmh = if (loc.hasSpeed() && loc.speed >= 0) loc.speed * 3.6 else 0.0
            currentSpeedKmh = speedKmh
            synchronized(pointsLock) {
                livePoints.add(doubleArrayOf(loc.latitude, loc.longitude, tsMs.toDouble(), speedKmh, loc.accuracy.toDouble()))
            }
            lastAcceptedLocation = loc
            saveCheckpoint()
            return
        }

        val distM = haversineMeters(prev.latitude, prev.longitude, loc.latitude, loc.longitude)
        val dtSec = ((tsMs - prev.time) / 1000.0).coerceAtLeast(0.5)
        val calcSpeedMps = distM / dtSec
        val reportedSpeedMps = if (loc.hasSpeed() && loc.speed >= 0f) loc.speed else calcSpeedMps.toFloat()

        // 2. Teleport / impossible spike filter (> 200 km/h)
        if (calcSpeedMps > MAX_SPEED_MPS) {
            Log.d(TAG, "Filtered GPS spike: dist=${"%.1f".format(distM)}m dt=${"%.1f".format(dtSec)}s speed=${"%.1f".format(calcSpeedMps * 3.6)}km/h")
            return
        }

        // 3. Stationary / low-speed drift filter (< 3 km/h and small movement)
        if (reportedSpeedMps < MIN_SPEED_MPS && distM < STATIONARY_OVERRIDE_M) {
            currentSpeedKmh = 0.0
            return
        }

        // 4. Minimum displacement filter (< 6m)
        if (distM < MIN_DISTANCE_METERS) {
            return
        }

        val speedKmh = (if (loc.hasSpeed() && loc.speed > 0.5f) loc.speed * 3.6 else calcSpeedMps * 3.6)
            .coerceIn(0.0, 200.0)

        currentDistanceMeters += distM
        currentSpeedKmh = speedKmh
        if (speedKmh > currentMaxSpeedKmh) {
            currentMaxSpeedKmh = speedKmh
        }

        synchronized(pointsLock) {
            livePoints.add(doubleArrayOf(loc.latitude, loc.longitude, tsMs.toDouble(), speedKmh, loc.accuracy.toDouble()))
        }
        lastAcceptedLocation = loc

        checkpointCounter++
        if (checkpointCounter % 5 == 0) {
            saveCheckpoint()
        }
    }

    private fun stopAndSaveTrip() {
        mainHandler.removeCallbacks(notifTicker)
        stopLocationUpdates()
        placeStopAnchor = null
        lastFixLocation = null

        val wasRunning = isRunning
        isRunning = false
        DrivePrefs.setTrackingActive(this, false)

        val endTimeMs = System.currentTimeMillis()
        // 일시정지 상태에서 종료해도 진행 중이던 일시정지 구간까지 합산해 주행 시간에서 뺀다.
        val finalPausedMs = pausedMsAt(endTimeMs)
        val pointsCopy: List<DoubleArray> = synchronized(pointsLock) {
            livePoints.toList()
        }
        synchronized(pointsLock) {
            livePoints.clear()
        }
        DrivePrefs.clearActiveTripCheckpoint(this)

        if (wasRunning && pointsCopy.size >= 2 && currentDistanceMeters >= 50.0) {
            val durationSec = ((endTimeMs - currentStartTimeMs - finalPausedMs) / 1000L).coerceAtLeast(1L)
            val distKm = currentDistanceMeters / 1000.0
            val avgSpeedKmh = if (durationSec > 0) (distKm / (durationSec / 3600.0)) else 0.0

            val tripJson = JSONObject().apply {
                put("id", currentTripId.ifBlank { "trip-$endTimeMs" })
                put("date", formatLocalDate(currentStartTimeMs))
                put("startTime", formatLocalIso(currentStartTimeMs))
                put("endTime", formatLocalIso(endTimeMs))
                put("durationSec", durationSec)
                put("pausedMs", finalPausedMs)
                put("distanceKm", Math.round(distKm * 100.0) / 100.0)
                put("avgSpeedKmh", Math.round(avgSpeedKmh * 10.0) / 10.0)
                put("maxSpeedKmh", Math.round(currentMaxSpeedKmh * 10.0) / 10.0)
                put("source", currentSource)
                put("btDeviceName", currentBtName)
                put("originAddress", "")
                put("destinationAddress", "")
                put("originName", "")
                put("destinationName", "")
                put("rawPointCount", rawPointCount)
                put("osrmMatched", false)
                val ptsArr = JSONArray()
                for (p in pointsCopy) {
                    ptsArr.put(JSONArray().apply {
                        put(Math.round(p[0] * 1_000_000.0) / 1_000_000.0)
                        put(Math.round(p[1] * 1_000_000.0) / 1_000_000.0)
                        put(p[2].toLong())
                        put(Math.round(p[3] * 10.0) / 10.0)
                    })
                }
                put("points", ptsArr)
            }

            // 1. Persist immediately to local native pending queue
            DrivePrefs.appendPendingTrip(this, tripJson)

            // 1b. Immediately reflect finished trip distance on the home screen widget
            val tripDateKey = tripJson.optString("date", DrivePrefs.currentDateKey())
            val tripDistKm = tripJson.optDouble("distanceKm", 0.0)
            DrivePrefs.addTripDistanceToWidgetStats(this, tripDateKey, tripDistKm)
            DriveWidgetProvider.updateAll(this)

            // 2. Notify WebView if open
            sendBroadcast(Intent(BROADCAST_TRIP_FINISHED).apply {
                setPackage(packageName)
                putExtra(EXTRA_TRIP_JSON, tripJson.toString())
            })

            // 3. Upload directly to Firestore REST API in background even if app is closed
            val appCtx = applicationContext
            serviceScope.launch {
                val uploaded = FirestoreRestUploader.uploadTrip(appCtx, tripJson)
                Log.i(TAG, "Background trip saved locally & Firestore uploaded=$uploaded id=${tripJson.optString("id")}")
                releaseWakeLock()
                stopForegroundCompat()
                stopSelf()
            }
            resetPauseState()
            return
        } else {
            Log.i(TAG, "Trip discarded (too short: points=${pointsCopy.size}, dist=${"%.1f".format(currentDistanceMeters)}m)")
            resetPauseState()
            sendLiveUpdateBroadcast()
            releaseWakeLock()
            stopForegroundCompat()
            stopSelf()
        }
    }

    private fun resetPauseState() {
        isPaused = false
        pausedAtMs = 0L
        pausedMsTotal = 0L
        autoResumeDetector.reset()
        autoResumedNoticeUntilMs = 0L
        resetAutoResumedState()
    }

    /**
     * 일시정지: GPS 업데이트·정차 감지를 멈추고 주행 시간을 고정한다.
     * 서비스는 포그라운드 상태로 유지되어 알림에서 바로 재개하거나 주행을 종료할 수 있다.
     * 같은 tripId·거리·경로 포인트를 그대로 이어 가고, 재개를 누르면 누적 일시정지 시간(pausedMsTotal)만큼
     * 주행 시간에서 제외한 채 같은 주행 세션으로 돌아온다.
     */
    private fun pauseTracking() {
        if (!isRunning || isPaused) return
        isPaused = true
        pausedAtMs = System.currentTimeMillis()
        // v1.0.50: 완전히 끄지 않고 자동 재개(20km/h 이상) 감지만을 위한 가벼운 위치 수신으로 전환한다.
        // 이 수신에서 받은 좌표는 거리·경로 포인트·타이머에 절대 누적하지 않는다.
        startPausedResumeWatch()
        placeStopAnchor = null
        lastFixLocation = null
        currentSpeedKmh = 0.0
        autoResumedNoticeUntilMs = 0L
        saveCheckpoint()
        updateNotification()
        sendLiveUpdateBroadcast()
        Log.i(TAG, "Paused drive tracking id=$currentTripId elapsedMs=${elapsedMsAt(System.currentTimeMillis())}")
    }

    /**
     * 재개: 경과한 일시정지를 pausedMsTotal에 누적하고 같은 주행 세션으로 GPS 기록을 다시 시작한다.
     * 재개 직후 첫 좌표는 lastAcceptedLocation=null 로 받아 새 기준점(origin)이 되므로
     * 일시정지 전 좌표와의 사이에 거리 합산·직선 점프가 생기지 않는다.
     */
    private fun resumeTracking(auto: Boolean = false, resumeLocation: Location? = null, resumeSpeedKmh: Double = 0.0) {
        if (!isRunning || !isPaused) return
        val now = System.currentTimeMillis()
        pausedMsTotal = AutoResumeDetector.settlePausedMs(pausedMsTotal, pausedAtMs, now)
        pausedAtMs = 0L
        isPaused = false
        autoResumeDetector.reset()
        if (auto && resumeLocation != null) {
            // 자동 재개: 20km/h 이상을 확인한 바로 그 좌표를 새 기준점으로 삼는다 →
            // 일시정지 중 이동분이나 정차 중 점프가 거리로 누적되지 않는다.
            lastAcceptedLocation = resumeLocation
            lastFixLocation = resumeLocation
            placeStopAnchor = null
            currentSpeedKmh = resumeSpeedKmh.coerceIn(0.0, 200.0)
            autoResumedNoticeUntilMs = now + AUTO_RESUMED_NOTICE_MS
            markAutoResumed(now)
        } else {
            lastAcceptedLocation = null
            currentSpeedKmh = 0.0
        }
        startLocationUpdates()
        saveCheckpoint()
        updateNotification()
        sendLiveUpdateBroadcast()
        Log.i(TAG, "Resumed drive tracking id=$currentTripId auto=$auto pausedTotalMs=$pausedMsTotal")
    }

    private fun stopLocationUpdates() {
        try {
            locationCallback?.let { fusedClient?.removeLocationUpdates(it) }
        } catch (_: Exception) {
        }
        locationCallback = null
        try {
            fallbackListener?.let { fallbackLocationManager?.removeUpdates(it) }
        } catch (_: Exception) {
        }
        fallbackListener = null
        removePausedWatchers()
    }

    private fun saveCheckpoint() {
        val cp = JSONObject().apply {
            put("id", currentTripId)
            put("startTimeMs", currentStartTimeMs)
            put("distanceM", currentDistanceMeters)
            put("maxSpeedKmh", currentMaxSpeedKmh)
            put("source", currentSource)
            put("btDeviceName", currentBtName)
            put("rawPointCount", rawPointCount)
            put("paused", isPaused)
            put("pausedMsTotal", pausedMsTotal)
            put("pausedAtMs", pausedAtMs)
            val arr = JSONArray()
            synchronized(pointsLock) {
                for (p in livePoints) {
                    arr.put(JSONArray().apply {
                        put(p[0])
                        put(p[1])
                        put(p[2])
                        put(p[3])
                        put(p[4])
                    })
                }
            }
            put("points", arr)
        }
        DrivePrefs.saveActiveTripCheckpoint(this, cp)
    }

    private fun sendLiveUpdateBroadcast() {
        sendBroadcast(Intent(BROADCAST_LIVE_UPDATE).apply {
            setPackage(packageName)
        })
    }

    private fun createNotificationChannel() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val nm = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
            val channel = NotificationChannel(
                CHANNEL_ID,
                "주행 기록 중 (GPS)",
                NotificationManager.IMPORTANCE_LOW
            ).apply {
                description = "차량 블루투스 연결 시 백그라운드 주행 경로를 기록합니다."
                setShowBadge(false)
            }
            nm.createNotificationChannel(channel)

            // 주유소·정비소·세차장 정차 감지: 실제 상단 푸시(헤드업) 알림 채널
            val placeChannel = NotificationChannel(
                PLACE_CHANNEL_ID,
                "주유소·정비소·세차장 정차 알림",
                NotificationManager.IMPORTANCE_HIGH
            ).apply {
                description = "차량 블루투스 주행 중 주유소·정비소·세차장에 정차하면 상단 알림으로 알려줍니다."
                enableVibration(true)
                setShowBadge(true)
            }
            nm.createNotificationChannel(placeChannel)
        }
    }

    private fun buildNotification(): Notification {
        val openIntent = Intent(this, MainActivity::class.java).apply {
            flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
        }
        val openPending = PendingIntent.getActivity(
            this, 0, openIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )

        val stopIntent = Intent(this, DriveTrackingService::class.java).apply {
            action = ACTION_STOP_AND_SAVE
        }
        val stopPending = PendingIntent.getService(
            this, 1, stopIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )

        val nowMs = System.currentTimeMillis()
        val showAutoResumeNotice = !isPaused && autoResumedNoticeUntilMs > nowMs
        val elapsedSec = elapsedMsAt(nowMs) / 1000L
        val mins = elapsedSec / 60
        val secs = elapsedSec % 60
        val distKm = currentDistanceMeters / 1000.0
        val modeLabel = if (currentSource == "bluetooth") "자동 기록" else "수동 기록"
        val contentText = if (isPaused) {
            String.format(
                Locale.KOREA,
                "⏸ 일시정지 중 · %s · %.2f km · %02d:%02d",
                modeLabel, distKm, mins, secs
            )
        } else if (showAutoResumeNotice) {
            String.format(
                Locale.KOREA,
                "20km/h 이상 감지 · 주행 기록을 자동으로 재개했어요 · %.2f km · %02d:%02d",
                distKm, mins, secs
            )
        } else {
            String.format(
                Locale.KOREA,
                "%s · %.2f km · %02d:%02d · %.0f km/h",
                modeLabel, distKm, mins, secs, currentSpeedKmh
            )
        }
        val title = when {
            isPaused -> "드라이브로그 · 주행 일시정지 중"
            showAutoResumeNotice -> "드라이브로그 · 주행 자동 재개됨"
            else -> "드라이브로그 · 주행 기록 중"
        }

        val togglePauseIntent = Intent(this, DriveTrackingService::class.java).apply {
            action = if (isPaused) ACTION_RESUME else ACTION_PAUSE
        }
        val togglePausePending = PendingIntent.getService(
            this, 4, togglePauseIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )

        return NotificationCompat.Builder(this, CHANNEL_ID)
            .setContentTitle(title)
            .setContentText(contentText)
            .setSmallIcon(R.drawable.ic_stat_drive)
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setCategory(NotificationCompat.CATEGORY_NAVIGATION)
            .setPriority(NotificationCompat.PRIORITY_LOW)
            .setContentIntent(openPending)
            .addAction(0, if (isPaused) "재개" else "일시정지", togglePausePending)
            .addAction(0, "주행 종료", stopPending)
            .build()
    }

    private fun updateNotification() {
        try {
            val nm = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
            nm.notify(NOTIF_ID, buildNotification())
        } catch (_: Exception) {
        }
    }

    private fun acquireWakeLock() {
        try {
            if (wakeLock == null) {
                val pm = getSystemService(Context.POWER_SERVICE) as PowerManager
                wakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "DriveLog::GpsWakeLock").apply {
                    setReferenceCounted(false)
                }
            }
            if (wakeLock?.isHeld == false) {
                // Up to 12 hours max safety timeout
                wakeLock?.acquire(12 * 60 * 60 * 1000L)
            }
        } catch (_: Exception) {
        }
    }

    private fun releaseWakeLock() {
        try {
            if (wakeLock?.isHeld == true) {
                wakeLock?.release()
            }
        } catch (_: Exception) {
        }
    }

    private fun stopForegroundCompat() {
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
                stopForeground(STOP_FOREGROUND_REMOVE)
            } else {
                @Suppress("DEPRECATION")
                stopForeground(true)
            }
        } catch (_: Exception) {
        }
    }

    override fun onDestroy() {
        mainHandler.removeCallbacks(notifTicker)
        stopLocationUpdates()
        releaseWakeLock()
        if (!isRunning) resetPauseState()
        serviceScope.cancel()
        super.onDestroy()
    }

    // ==================== 주유소·정비소·세차장 정차 감지 (네이티브 백그라운드) ====================

    /**
     * docs/app.js handleGasStationStopCheck() 와 동일한 규칙:
     * - 차량 블루투스 주행(source == "bluetooth") 중 + 사용자 설정 fuelStationAlertEnabled 켜짐
     * - 정비소: 70m 이내 + 10km/h 미만이면 15초 간격으로 조회해 즉시 감지
     * - 주유소/세차장: 8km/h 미만으로 35m 반경을 60초 이상 벗어나지 않으면 65m 이내 OL7(주유소) → 70m 이내 '세차' 키워드 순으로 조회
     * - 15분 쿨다운(DrivePrefs에 저장 — 웹 프롬프트와 공유)
     * - 감지 시 IMPORTANCE_HIGH 채널(drivelog_place_alert)로 상단 푸시 알림
     */
    private fun maybeDetectPlaceStop(loc: Location, nowMs: Long) {
        if (!DrivePrefs.isFuelStationAlertEnabled(this)) {
            placeStopAnchor = null
            return
        }
        if (currentSource != "bluetooth") {
            placeStopAnchor = null
            return
        }
        if (DrivePrefs.isPlaceAlertCoolingDown(this, nowMs)) return

        val fixTs = if (loc.time > 0) loc.time else nowMs
        if (nowMs - fixTs > 20_000L) return

        val lat = loc.latitude
        val lng = loc.longitude
        val hasReportedSpeed = loc.hasSpeed() && loc.speed >= 0f
        val speedKmh = if (hasReportedSpeed) loc.speed * 3.6 else currentSpeedKmh

        // 1) 정비소(오토큐·자동차정비): 70m 이내 + 10km/h 미만이면 즉시 감지 (15초 간격 조회)
        if (speedKmh < 10.0 && nowMs - lastMaintLookupMs >= MAINT_LOOKUP_INTERVAL_MS && !maintLookupInFlight) {
            lastMaintLookupMs = nowMs
            maintLookupInFlight = true
            serviceScope.launch {
                try {
                    val maintName = kakaoKeywordSearch("오토큐", lat, lng, MAINT_SEARCH_RADIUS_M)
                        ?: kakaoKeywordSearch("자동차정비", lat, lng, MAINT_SEARCH_RADIUS_M)
                    if (!maintName.isNullOrBlank()) {
                        triggerPlaceAlert("maint", maintName, lat, lng)
                    }
                } catch (_: Exception) {
                } finally {
                    maintLookupInFlight = false
                }
            }
        }

        // 2) 주유소/세차장: 속도 8km/h 미만으로 35m 이내 60초 이상 머문 경우
        if (speedKmh >= 8.0) {
            placeStopAnchor = null
            return
        }
        val anchor = placeStopAnchor
        if (anchor == null) {
            placeStopAnchor = PlaceAnchor(lat, lng, nowMs)
            return
        }
        val moved = haversineMeters(anchor.lat, anchor.lng, lat, lng)
        if (moved > PLACE_STOP_RADIUS_M) {
            placeStopAnchor = PlaceAnchor(lat, lng, nowMs)
            return
        }
        if (nowMs - anchor.sinceMs < PLACE_STOP_MIN_MS) return
        if (nowMs - lastPlaceLookupMs < PLACE_LOOKUP_INTERVAL_MS || placeLookupInFlight) return

        lastPlaceLookupMs = nowMs
        placeLookupInFlight = true
        serviceScope.launch {
            try {
                val gasName = kakaoCategorySearch("OL7", lat, lng, FUEL_SEARCH_RADIUS_M)
                if (!gasName.isNullOrBlank()) {
                    triggerPlaceAlert("fuel", gasName, lat, lng)
                    return@launch
                }
                val washName = kakaoKeywordSearch("세차", lat, lng, WASH_SEARCH_RADIUS_M)
                if (!washName.isNullOrBlank()) {
                    triggerPlaceAlert("wash", washName, lat, lng)
                }
            } catch (_: Exception) {
            } finally {
                placeLookupInFlight = false
            }
        }
    }

    private fun triggerPlaceAlert(type: String, name: String, lat: Double, lng: Double) {
        mainHandler.post {
            try {
                if (!isRunning || currentSource != "bluetooth") return@post
                if (!DrivePrefs.isFuelStationAlertEnabled(this)) return@post
                val now = System.currentTimeMillis()
                if (DrivePrefs.isPlaceAlertCoolingDown(this, now)) return@post

                DrivePrefs.recordPlaceAlertShown(this, type, name, now)
                placeStopAnchor = null

                val dateStr = formatLocalDate(now)
                showPlaceAlertNotification(type, name, dateStr, now, lat, lng)

                // 앱(WebView)이 살아 있으면 쿨다운을 공유해 같은 정차로 인앱 프롬프트가 중복 뜨지 않게 한다
                val json = buildPlaceAlertJson(type, name, dateStr, now, lat, lng)
                sendBroadcast(Intent(BROADCAST_PLACE_ALERT_DETECTED).apply {
                    setPackage(packageName)
                    putExtra(EXTRA_PLACE_ALERT_JSON, json.toString())
                })
                Log.i(TAG, "Place stop alert shown: type=$type name=$name date=$dateStr")
            } catch (_: Exception) {
            }
        }
    }

    private fun buildPlaceAlertJson(
        type: String,
        name: String,
        dateStr: String,
        tsMs: Long,
        lat: Double,
        lng: Double
    ): JSONObject = JSONObject().apply {
        put("type", type)
        put("name", name)
        put("date", dateStr)
        put("ts", tsMs)
        put("lat", lat)
        put("lng", lng)
    }

    private fun showPlaceAlertNotification(
        type: String,
        name: String,
        dateStr: String,
        tsMs: Long,
        lat: Double,
        lng: Double
    ) {
        val title: String
        val verb: String
        val fallbackPlace: String
        when (type) {
            "maint" -> {
                title = "🔧 정비소 정차 감지"
                verb = "정비 기록을 남기세요"
                fallbackPlace = "주변 정비소"
            }
            "wash" -> {
                title = "🫧 세차장 정차 감지"
                verb = "세차 기록을 남기세요"
                fallbackPlace = "주변 세차장"
            }
            else -> {
                title = "⛽ 주유소 정차 감지"
                verb = "주유 기록을 남기세요"
                fallbackPlace = "주변 주유소"
            }
        }
        val body = if (name.isNotBlank()) {
            "'$name'에 1분 이상 정차 중입니다. 탭해서 $verb."
        } else {
            "${fallbackPlace}에 1분 이상 정차 중입니다. 탭해서 $verb."
        }

        val tapIntent = Intent(this, MainActivity::class.java).apply {
            flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
            putExtra(EXTRA_PLACE_TYPE, type)
            putExtra(EXTRA_PLACE_NAME, name)
            putExtra(EXTRA_PLACE_DATE, dateStr)
            putExtra(EXTRA_PLACE_TS, tsMs)
            putExtra(EXTRA_PLACE_LAT, lat)
            putExtra(EXTRA_PLACE_LNG, lng)
        }
        val pending = PendingIntent.getActivity(
            this, 3, tapIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )

        val notif = NotificationCompat.Builder(this, PLACE_CHANNEL_ID)
            .setSmallIcon(R.drawable.ic_stat_drive)
            .setContentTitle(title)
            .setContentText(body)
            .setStyle(NotificationCompat.BigTextStyle().bigText(body))
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            .setCategory(NotificationCompat.CATEGORY_EVENT)
            .setAutoCancel(true)
            .setContentIntent(pending)
            .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
            .build()

        try {
            val nm = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
            nm.notify(PLACE_NOTIF_ID, notif)
        } catch (_: Exception) {
        }
    }

    // ==================== Kakao Local 장소 검색 (네이티브 HTTP) ====================
    // 저장소에는 Kakao Maps JS SDK 키만 있어서, 같은 JS 키 + 등록된 웹 도메인 출처(KA 헤더)로 호출한다.
    private fun kakaoCategorySearch(code: String, lat: Double, lng: Double, radius: Int): String? {
        val urlStr = "https://dapi.kakao.com/v2/local/search/category.json" +
            "?category_group_code=${URLEncoder.encode(code, "UTF-8")}" +
            "&x=$lng&y=$lat&radius=$radius&size=5&sort=distance"
        return kakaoSearchRequest(urlStr, radius)
    }

    private fun kakaoKeywordSearch(query: String, lat: Double, lng: Double, radius: Int): String? {
        val urlStr = "https://dapi.kakao.com/v2/local/search/keyword.json" +
            "?query=${URLEncoder.encode(query, "UTF-8")}" +
            "&x=$lng&y=$lat&radius=$radius&size=5&sort=distance"
        return kakaoSearchRequest(urlStr, radius)
    }

    private fun kakaoSearchRequest(urlStr: String, radius: Int): String? {
        var conn: HttpURLConnection? = null
        try {
            conn = (URL(urlStr).openConnection() as HttpURLConnection).apply {
                requestMethod = "GET"
                connectTimeout = 4000
                readTimeout = 4000
                setRequestProperty("Authorization", "KakaoAK $KAKAO_JS_KEY")
                setRequestProperty("KA", "sdk/1.0.0 os/javascript origin/$KAKAO_ORIGIN")
                setRequestProperty("Origin", KAKAO_ORIGIN)
                setRequestProperty("Referer", "$KAKAO_ORIGIN/drivelog/")
            }
            val httpCode = conn.responseCode
            if (httpCode != 200) {
                Log.w(TAG, "Kakao place search HTTP $httpCode")
                return null
            }
            val body = conn.inputStream.bufferedReader(Charsets.UTF_8).use { it.readText() }
            val docs = JSONObject(body).optJSONArray("documents") ?: return null
            for (i in 0 until docs.length()) {
                val doc = docs.optJSONObject(i) ?: continue
                val name = doc.optString("place_name", "").trim()
                val distance = doc.optString("distance", "").toDoubleOrNull() ?: 99999.0
                if (name.isNotEmpty() && distance <= radius.toDouble()) return name
            }
            return null
        } catch (e: Exception) {
            Log.w(TAG, "Kakao place search failed: ${e.message}")
            return null
        } finally {
            try {
                conn?.disconnect()
            } catch (_: Exception) {
            }
        }
    }

    private fun haversineMeters(lat1: Double, lon1: Double, lat2: Double, lon2: Double): Double {
        val r = 6371000.0
        val dLat = Math.toRadians(lat2 - lat1)
        val dLon = Math.toRadians(lon2 - lon1)
        val a = sin(dLat / 2) * sin(dLat / 2) +
            cos(Math.toRadians(lat1)) * cos(Math.toRadians(lat2)) *
            sin(dLon / 2) * sin(dLon / 2)
        return 2 * r * atan2(sqrt(a), sqrt(1 - a))
    }

    private fun formatLocalDate(ms: Long): String {
        val sdf = SimpleDateFormat("yyyy-MM-dd", Locale.US)
        return sdf.format(Date(ms))
    }

    private fun formatLocalIso(ms: Long): String {
        val sdf = SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss", Locale.US)
        return sdf.format(Date(ms))
    }
}
