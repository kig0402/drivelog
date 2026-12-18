package com.drivelog.app

import android.content.Context
import android.util.Log
import org.json.JSONObject
import java.io.BufferedReader
import java.io.InputStreamReader
import java.io.OutputStreamWriter
import java.net.HttpURLConnection
import java.net.URL
import java.net.URLEncoder
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.TimeZone

/**
 * Lightweight Firestore REST uploader so trips finished in the background
 * (when the app UI is completely closed/swiped away) are persisted directly
 * to Firebase under haru_users/{uid}/drivelog_trips/{tripId}.
 */
object FirestoreRestUploader {
    private const val TAG = "DriveLogUploader"

    fun uploadTrip(context: Context, tripJson: JSONObject): Boolean {
        val creds = DrivePrefs.getFirebaseCredentials(context) ?: run {
            Log.d(TAG, "No Firebase credentials stored yet; trip kept in local pending queue.")
            return false
        }

        val tripId = tripJson.optString("id", "").replace(Regex("[/.#\$\\[\\]]"), "_")
        if (tripId.isBlank()) return false

        return try {
            val idToken = exchangeRefreshToken(creds.apiKey, creds.refreshToken) ?: return false
            val nowIso = utcIsoNow()
            val endpoint =
                "https://firestore.googleapis.com/v1/projects/${creds.projectId}/databases/(default)/documents/" +
                    "haru_users/${creds.uid}/drivelog_trips/$tripId"

            val body = JSONObject().apply {
                put("fields", JSONObject().apply {
                    put("payload", JSONObject().put("stringValue", tripJson.toString()))
                    put("updatedAt", JSONObject().put("stringValue", nowIso))
                })
            }

            val conn = (URL(endpoint).openConnection() as HttpURLConnection).apply {
                requestMethod = "PATCH"
                connectTimeout = 12000
                readTimeout = 15000
                doOutput = true
                setRequestProperty("Authorization", "Bearer $idToken")
                setRequestProperty("Content-Type", "application/json; charset=UTF-8")
            }

            OutputStreamWriter(conn.outputStream, Charsets.UTF_8).use { writer ->
                writer.write(body.toString())
                writer.flush()
            }

            val code = conn.responseCode
            conn.disconnect()
            val ok = code in 200..299
            Log.d(TAG, "Firestore REST upload tripId=$tripId status=$code ok=$ok")
            ok
        } catch (e: Exception) {
            Log.e(TAG, "Firestore REST upload failed: ${e.message}")
            false
        }
    }

    private fun exchangeRefreshToken(apiKey: String, refreshToken: String): String? {
        return try {
            val url = URL("https://securetoken.googleapis.com/v1/token?key=$apiKey")
            val conn = (url.openConnection() as HttpURLConnection).apply {
                requestMethod = "POST"
                connectTimeout = 10000
                readTimeout = 10000
                doOutput = true
                setRequestProperty("Content-Type", "application/x-www-form-urlencoded")
            }
            val form = "grant_type=refresh_token&refresh_token=${URLEncoder.encode(refreshToken, "UTF-8")}"
            OutputStreamWriter(conn.outputStream, Charsets.UTF_8).use { it.write(form) }

            val code = conn.responseCode
            if (code !in 200..299) {
                conn.disconnect()
                return null
            }
            val responseText = BufferedReader(InputStreamReader(conn.inputStream, Charsets.UTF_8)).use {
                it.readText()
            }
            conn.disconnect()
            val obj = JSONObject(responseText)
            obj.optString("id_token", "").ifBlank { null }
        } catch (e: Exception) {
            Log.e(TAG, "Refresh token exchange failed: ${e.message}")
            null
        }
    }

    private fun utcIsoNow(): String {
        val sdf = SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss.SSS'Z'", Locale.US)
        sdf.timeZone = TimeZone.getTimeZone("UTC")
        return sdf.format(Date())
    }
}
