package com.drivelog.app

import android.content.Context
import android.content.SharedPreferences
import org.json.JSONArray
import org.json.JSONObject
import java.io.File

object DrivePrefs {
    const val PLACE_ALERT_COOLDOWN_MS = 15 * 60 * 1000L

    private const val PREFS_NAME = "drivelog_native_prefs"
    private const val KEY_BT_ADDRESS = "target_bt_address"
    private const val KEY_BT_NAME = "target_bt_name"
    private const val KEY_AUTO_ENABLED = "auto_tracking_enabled"
    private const val KEY_FB_UID = "fb_uid"
    private const val KEY_FB_REFRESH_TOKEN = "fb_refresh_token"
    private const val KEY_FB_API_KEY = "fb_api_key"
    private const val KEY_FB_PROJECT_ID = "fb_project_id"
    private const val KEY_IS_TRACKING = "is_tracking_active"
    private const val KEY_HIPASS_AUTO_ENABLED = "hipass_auto_enabled"
    private const val KEY_STATEMENT_NOTICE_SEEN = "shinhan_statement_notice_seen"
    private const val KEY_FUEL_STATION_ALERT_ENABLED = "fuel_station_alert_enabled"
    private const val KEY_PLACE_ALERT_LAST_TS = "place_alert_last_ts"
    private const val KEY_PLACE_ALERT_LAST_TYPE = "place_alert_last_type"
    private const val KEY_PLACE_ALERT_LAST_NAME = "place_alert_last_name"
    private const val KEY_WIDGET_TODAY_KM = "widget_today_km"
    private const val KEY_WIDGET_TODAY_KEY = "widget_today_key"
    private const val KEY_WIDGET_WEEK_KM = "widget_week_km"
    private const val KEY_WIDGET_WEEK_KEY = "widget_week_key"
    private const val KEY_WIDGET_MONTH_KM = "widget_month_km"
    private const val KEY_WIDGET_MONTH_KEY = "widget_month_key"
    private const val KEY_WIDGET_UPDATED_AT = "widget_updated_at"
    private const val KEY_CARE_ALERTS_JSON = "care_alerts_json"
    private const val KEY_CARE_NOTIF_STATE_JSON = "care_notif_state_json"
    private const val KEY_CARE_NOTIF_ENABLED = "care_notif_enabled"

    private const val ACTIVE_TRIP_FILE = "drivelog_active_trip.json"
    private const val PENDING_TRIPS_FILE = "drivelog_pending_trips.json"
    private const val PENDING_HIPASS_FILE = "drivelog_pending_hipass.json"
    private const val PENDING_PLACE_ALERT_FILE = "drivelog_pending_place_alert.json"
    private const val PENDING_OPEN_ACTION_FILE = "drivelog_pending_open_action.json"

    private val fileLock = Any()

    private fun prefs(context: Context): SharedPreferences =
        context.applicationContext.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)

    fun setTargetCarBluetooth(context: Context, address: String, name: String) {
        prefs(context).edit()
            .putString(KEY_BT_ADDRESS, address.trim().uppercase())
            .putString(KEY_BT_NAME, name.trim())
            .apply()
    }

    fun clearTargetCarBluetooth(context: Context) {
        prefs(context).edit()
            .remove(KEY_BT_ADDRESS)
            .remove(KEY_BT_NAME)
            .apply()
    }

    fun getTargetBtAddress(context: Context): String =
        prefs(context).getString(KEY_BT_ADDRESS, "") ?: ""

    fun getTargetBtName(context: Context): String =
        prefs(context).getString(KEY_BT_NAME, "") ?: ""

    fun setAutoTrackingEnabled(context: Context, enabled: Boolean) {
        prefs(context).edit().putBoolean(KEY_AUTO_ENABLED, enabled).apply()
    }

    fun isAutoTrackingEnabled(context: Context): Boolean =
        prefs(context).getBoolean(KEY_AUTO_ENABLED, true)

    fun setTrackingActive(context: Context, active: Boolean) {
        prefs(context).edit().putBoolean(KEY_IS_TRACKING, active).apply()
    }

    fun isTrackingActive(context: Context): Boolean =
        prefs(context).getBoolean(KEY_IS_TRACKING, false)

    fun saveFirebaseCredentials(
        context: Context,
        uid: String,
        refreshToken: String,
        apiKey: String,
        projectId: String
    ) {
        prefs(context).edit()
            .putString(KEY_FB_UID, uid)
            .putString(KEY_FB_REFRESH_TOKEN, refreshToken)
            .putString(KEY_FB_API_KEY, apiKey)
            .putString(KEY_FB_PROJECT_ID, projectId)
            .apply()
    }

    fun clearFirebaseCredentials(context: Context) {
        prefs(context).edit()
            .remove(KEY_FB_UID)
            .remove(KEY_FB_REFRESH_TOKEN)
            .apply()
    }

    data class FirebaseCreds(
        val uid: String,
        val refreshToken: String,
        val apiKey: String,
        val projectId: String
    )

    fun getFirebaseCredentials(context: Context): FirebaseCreds? {
        val p = prefs(context)
        val uid = p.getString(KEY_FB_UID, "") ?: ""
        val rt = p.getString(KEY_FB_REFRESH_TOKEN, "") ?: ""
        val apiKey = p.getString(KEY_FB_API_KEY, "") ?: ""
        val projectId = p.getString(KEY_FB_PROJECT_ID, "") ?: ""
        if (uid.isBlank() || rt.isBlank() || apiKey.isBlank() || projectId.isBlank()) return null
        return FirebaseCreds(uid, rt, apiKey, projectId)
    }

    fun saveActiveTripCheckpoint(context: Context, json: JSONObject) {
        synchronized(fileLock) {
            try {
                File(context.applicationContext.filesDir, ACTIVE_TRIP_FILE)
                    .writeText(json.toString(), Charsets.UTF_8)
            } catch (_: Exception) {
            }
        }
    }

    fun loadActiveTripCheckpoint(context: Context): JSONObject? {
        synchronized(fileLock) {
            return try {
                val f = File(context.applicationContext.filesDir, ACTIVE_TRIP_FILE)
                if (!f.exists()) null else JSONObject(f.readText(Charsets.UTF_8))
            } catch (_: Exception) {
                null
            }
        }
    }

    fun clearActiveTripCheckpoint(context: Context) {
        synchronized(fileLock) {
            try {
                val f = File(context.applicationContext.filesDir, ACTIVE_TRIP_FILE)
                if (f.exists()) f.delete()
            } catch (_: Exception) {
            }
        }
    }

    fun appendPendingTrip(context: Context, trip: JSONObject) {
        synchronized(fileLock) {
            try {
                val arr = loadPendingTrips(context)
                val tripId = trip.optString("id", "")
                val next = JSONArray()
                for (i in 0 until arr.length()) {
                    val item = arr.optJSONObject(i) ?: continue
                    if (item.optString("id", "") != tripId) {
                        next.put(item)
                    }
                }
                next.put(trip)
                File(context.applicationContext.filesDir, PENDING_TRIPS_FILE)
                    .writeText(next.toString(), Charsets.UTF_8)
            } catch (_: Exception) {
            }
        }
    }

    fun loadPendingTrips(context: Context): JSONArray {
        synchronized(fileLock) {
            return try {
                val f = File(context.applicationContext.filesDir, PENDING_TRIPS_FILE)
                if (!f.exists()) JSONArray() else JSONArray(f.readText(Charsets.UTF_8))
            } catch (_: Exception) {
                JSONArray()
            }
        }
    }

    fun removePendingTripsByIds(context: Context, ids: Set<String>) {
        if (ids.isEmpty()) return
        synchronized(fileLock) {
            try {
                val arr = loadPendingTrips(context)
                val next = JSONArray()
                for (i in 0 until arr.length()) {
                    val item = arr.optJSONObject(i) ?: continue
                    if (!ids.contains(item.optString("id", ""))) {
                        next.put(item)
                    }
                }
                File(context.applicationContext.filesDir, PENDING_TRIPS_FILE)
                    .writeText(next.toString(), Charsets.UTF_8)
            } catch (_: Exception) {
            }
        }
    }

    fun setHipassAutoEnabled(context: Context, enabled: Boolean) {
        prefs(context).edit().putBoolean(KEY_HIPASS_AUTO_ENABLED, enabled).apply()
    }

    fun isHipassAutoEnabled(context: Context): Boolean =
        prefs(context).getBoolean(KEY_HIPASS_AUTO_ENABLED, true)

    /**
     * 신한카드 '간편 모바일 명세서' 알림 중복 방지: 알림 본문 해시별 마지막 표시 시각을 저장하고,
     * 같은 해시가 6시간 안에 다시 오면 false(재표시 안 함)를 돌려준다.
     */
    fun shouldPostShinhanStatementNotice(
        context: Context,
        dedupHash: String,
        nowMs: Long = System.currentTimeMillis()
    ): Boolean {
        if (dedupHash.isBlank()) return false
        synchronized(fileLock) {
            return try {
                val p = prefs(context)
                val raw = p.getString(KEY_STATEMENT_NOTICE_SEEN, "") ?: ""
                val (show, next) = PaymentNotificationParser.recordStatementNoticeShown(raw, dedupHash, nowMs)
                if (show) p.edit().putString(KEY_STATEMENT_NOTICE_SEEN, next).apply()
                show
            } catch (_: Exception) {
                true
            }
        }
    }

    // ===== 소모품·케어 푸시 알림 (v1.0.49) =====
    fun saveCareAlertsJson(context: Context, json: String) {
        prefs(context).edit().putString(KEY_CARE_ALERTS_JSON, json).apply()
    }

    fun loadCareAlertsJson(context: Context): String =
        prefs(context).getString(KEY_CARE_ALERTS_JSON, "") ?: ""

    fun saveCareNotifState(context: Context, json: String) {
        prefs(context).edit().putString(KEY_CARE_NOTIF_STATE_JSON, json).apply()
    }

    fun loadCareNotifState(context: Context): String =
        prefs(context).getString(KEY_CARE_NOTIF_STATE_JSON, "") ?: ""

    fun setCareNotifEnabled(context: Context, enabled: Boolean) {
        prefs(context).edit().putBoolean(KEY_CARE_NOTIF_ENABLED, enabled).apply()
    }

    fun isCareNotifEnabled(context: Context): Boolean =
        prefs(context).getBoolean(KEY_CARE_NOTIF_ENABLED, true)

    // ===== 주유소·정비소·세차장 정차 알림 (웹 설정 ↔ 네이티브 공유) =====
    fun setFuelStationAlertEnabled(context: Context, enabled: Boolean) {
        prefs(context).edit().putBoolean(KEY_FUEL_STATION_ALERT_ENABLED, enabled).apply()
    }

    fun isFuelStationAlertEnabled(context: Context): Boolean =
        prefs(context).getBoolean(KEY_FUEL_STATION_ALERT_ENABLED, true)

    fun getLastPlaceAlertTs(context: Context): Long =
        prefs(context).getLong(KEY_PLACE_ALERT_LAST_TS, 0L)

    fun getLastPlaceAlertType(context: Context): String =
        prefs(context).getString(KEY_PLACE_ALERT_LAST_TYPE, "") ?: ""

    fun getLastPlaceAlertName(context: Context): String =
        prefs(context).getString(KEY_PLACE_ALERT_LAST_NAME, "") ?: ""

    /** 같은 종류/위치 15분 쿨다운을 웹(gasPromptCooldownUntil)과 네이티브가 함께 쓴다. */
    fun recordPlaceAlertShown(
        context: Context,
        type: String,
        name: String,
        tsMs: Long = System.currentTimeMillis()
    ) {
        prefs(context).edit()
            .putLong(KEY_PLACE_ALERT_LAST_TS, tsMs)
            .putString(KEY_PLACE_ALERT_LAST_TYPE, type)
            .putString(KEY_PLACE_ALERT_LAST_NAME, name)
            .apply()
    }

    fun isPlaceAlertCoolingDown(context: Context, nowMs: Long = System.currentTimeMillis()): Boolean {
        val last = getLastPlaceAlertTs(context)
        return last > 0 && nowMs - last < PLACE_ALERT_COOLDOWN_MS
    }

    /** 알림 탭으로 앱이 열렸을 때 WebView가 바로 주유/정비/세차 입력 모달을 열 수 있도록 보관하는 대기 알림. */
    fun setPendingPlaceAlert(context: Context, json: JSONObject) {
        synchronized(fileLock) {
            try {
                File(context.applicationContext.filesDir, PENDING_PLACE_ALERT_FILE)
                    .writeText(json.toString(), Charsets.UTF_8)
            } catch (_: Exception) {
            }
        }
    }

    fun loadPendingPlaceAlert(context: Context): JSONObject? {
        synchronized(fileLock) {
            return try {
                val f = File(context.applicationContext.filesDir, PENDING_PLACE_ALERT_FILE)
                if (!f.exists()) null else JSONObject(f.readText(Charsets.UTF_8))
            } catch (_: Exception) {
                null
            }
        }
    }

    fun clearPendingPlaceAlert(context: Context) {
        synchronized(fileLock) {
            try {
                val f = File(context.applicationContext.filesDir, PENDING_PLACE_ALERT_FILE)
                if (f.exists()) f.delete()
            } catch (_: Exception) {
            }
        }
    }

    /** 알림 탭으로 앱이 열렸을 때 WebView가 차계부 기타 등록 모달을 열 수 있도록 보관하는 대기 액션. */
    fun setPendingOpenAction(context: Context, json: JSONObject) {
        synchronized(fileLock) {
            try {
                File(context.applicationContext.filesDir, PENDING_OPEN_ACTION_FILE)
                    .writeText(json.toString(), Charsets.UTF_8)
            } catch (_: Exception) {
            }
        }
    }

    fun loadPendingOpenAction(context: Context): JSONObject? {
        synchronized(fileLock) {
            return try {
                val f = File(context.applicationContext.filesDir, PENDING_OPEN_ACTION_FILE)
                if (!f.exists()) null else JSONObject(f.readText(Charsets.UTF_8))
            } catch (_: Exception) {
                null
            }
        }
    }

    fun clearPendingOpenAction(context: Context) {
        synchronized(fileLock) {
            try {
                val f = File(context.applicationContext.filesDir, PENDING_OPEN_ACTION_FILE)
                if (f.exists()) f.delete()
            } catch (_: Exception) {
            }
        }
    }

    fun appendPendingHipass(context: Context, item: JSONObject): Boolean {
        synchronized(fileLock) {
            return try {
                val arr = loadPendingHipass(context)
                val dedup = item.optString("dedupHash", "")
                for (i in 0 until arr.length()) {
                    val existing = arr.optJSONObject(i) ?: continue
                    if (dedup.isNotBlank() && existing.optString("dedupHash", "") == dedup) {
                        return false
                    }
                }
                arr.put(item)
                File(context.applicationContext.filesDir, PENDING_HIPASS_FILE)
                    .writeText(arr.toString(), Charsets.UTF_8)
                true
            } catch (_: Exception) {
                false
            }
        }
    }

    fun loadPendingHipass(context: Context): JSONArray {
        synchronized(fileLock) {
            return try {
                val f = File(context.applicationContext.filesDir, PENDING_HIPASS_FILE)
                if (!f.exists()) JSONArray() else JSONArray(f.readText(Charsets.UTF_8))
            } catch (_: Exception) {
                JSONArray()
            }
        }
    }

    fun removePendingHipassByIds(context: Context, ids: Set<String>) {
        if (ids.isEmpty()) return
        synchronized(fileLock) {
            try {
                val arr = loadPendingHipass(context)
                val next = JSONArray()
                for (i in 0 until arr.length()) {
                    val item = arr.optJSONObject(i) ?: continue
                    if (!ids.contains(item.optString("id", ""))) {
                        next.put(item)
                    }
                }
                File(context.applicationContext.filesDir, PENDING_HIPASS_FILE)
                    .writeText(next.toString(), Charsets.UTF_8)
            } catch (_: Exception) {
            }
        }
    }

    data class WidgetStats(
        val todayKm: Double,
        val weekKm: Double,
        val monthKm: Double,
        val updatedAt: Long
    )

    fun currentDateKey(cal: java.util.Calendar = java.util.Calendar.getInstance()): String {
        val y = cal.get(java.util.Calendar.YEAR)
        val m = cal.get(java.util.Calendar.MONTH) + 1
        val d = cal.get(java.util.Calendar.DAY_OF_MONTH)
        return String.format(java.util.Locale.US, "%04d-%02d-%02d", y, m, d)
    }

    /** Monday-start week key (yyyy-MM-dd), matching docs/app.js getStatPeriodRange(). */
    fun currentWeekKey(cal: java.util.Calendar = java.util.Calendar.getInstance()): String {
        val c = cal.clone() as java.util.Calendar
        val dow = c.get(java.util.Calendar.DAY_OF_WEEK) // Sun=1, Mon=2..Sat=7
        val offsetFromMonday = (dow + 5) % 7 // Mon=0..Sun=6
        c.add(java.util.Calendar.DAY_OF_MONTH, -offsetFromMonday)
        return currentDateKey(c)
    }

    fun currentMonthKey(cal: java.util.Calendar = java.util.Calendar.getInstance()): String {
        val y = cal.get(java.util.Calendar.YEAR)
        val m = cal.get(java.util.Calendar.MONTH) + 1
        return String.format(java.util.Locale.US, "%04d-%02d", y, m)
    }

    fun saveWidgetStats(
        context: Context,
        todayKm: Double,
        weekKm: Double,
        monthKm: Double,
        todayKey: String = currentDateKey(),
        weekKey: String = currentWeekKey(),
        monthKey: String = currentMonthKey()
    ) {
        prefs(context).edit()
            .putString(KEY_WIDGET_TODAY_KM, todayKm.coerceAtLeast(0.0).toString())
            .putString(KEY_WIDGET_TODAY_KEY, todayKey)
            .putString(KEY_WIDGET_WEEK_KM, weekKm.coerceAtLeast(0.0).toString())
            .putString(KEY_WIDGET_WEEK_KEY, weekKey)
            .putString(KEY_WIDGET_MONTH_KM, monthKm.coerceAtLeast(0.0).toString())
            .putString(KEY_WIDGET_MONTH_KEY, monthKey)
            .putLong(KEY_WIDGET_UPDATED_AT, System.currentTimeMillis())
            .apply()
    }

    fun loadWidgetStats(context: Context): WidgetStats {
        val p = prefs(context)
        val nowToday = currentDateKey()
        val nowWeek = currentWeekKey()
        val nowMonth = currentMonthKey()

        val savedTodayKey = p.getString(KEY_WIDGET_TODAY_KEY, "") ?: ""
        val savedWeekKey = p.getString(KEY_WIDGET_WEEK_KEY, "") ?: ""
        val savedMonthKey = p.getString(KEY_WIDGET_MONTH_KEY, "") ?: ""

        val todayKm = if (savedTodayKey == nowToday) {
            p.getString(KEY_WIDGET_TODAY_KM, "0")?.toDoubleOrNull() ?: 0.0
        } else 0.0
        val weekKm = if (savedWeekKey == nowWeek) {
            p.getString(KEY_WIDGET_WEEK_KM, "0")?.toDoubleOrNull() ?: 0.0
        } else 0.0
        val monthKm = if (savedMonthKey == nowMonth) {
            p.getString(KEY_WIDGET_MONTH_KM, "0")?.toDoubleOrNull() ?: 0.0
        } else 0.0
        val updatedAt = p.getLong(KEY_WIDGET_UPDATED_AT, 0L)

        return WidgetStats(todayKm, weekKm, monthKm, updatedAt)
    }

    fun addTripDistanceToWidgetStats(context: Context, tripDateKey: String, distanceKm: Double) {
        if (distanceKm <= 0.0) return
        val cur = loadWidgetStats(context)
        val nowToday = currentDateKey()
        val nowWeek = currentWeekKey()
        val nowMonth = currentMonthKey()

        val nextToday = if (tripDateKey == nowToday) cur.todayKm + distanceKm else cur.todayKm
        val nextWeek = if (tripDateKey >= nowWeek && tripDateKey <= nowToday) cur.weekKm + distanceKm else cur.weekKm
        val nextMonth = if (tripDateKey.startsWith(nowMonth)) cur.monthKm + distanceKm else cur.monthKm

        saveWidgetStats(
            context = context,
            todayKm = nextToday,
            weekKm = nextWeek,
            monthKm = nextMonth,
            todayKey = nowToday,
            weekKey = nowWeek,
            monthKey = nowMonth
        )
    }
}
