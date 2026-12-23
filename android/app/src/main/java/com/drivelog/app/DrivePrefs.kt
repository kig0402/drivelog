package com.drivelog.app

import android.content.Context
import android.content.SharedPreferences
import org.json.JSONArray
import org.json.JSONObject
import java.io.File

object DrivePrefs {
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

    private const val ACTIVE_TRIP_FILE = "drivelog_active_trip.json"
    private const val PENDING_TRIPS_FILE = "drivelog_pending_trips.json"
    private const val PENDING_HIPASS_FILE = "drivelog_pending_hipass.json"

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
}
