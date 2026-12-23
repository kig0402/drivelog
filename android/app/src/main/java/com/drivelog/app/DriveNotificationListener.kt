package com.drivelog.app

import android.app.Notification
import android.content.Intent
import android.service.notification.NotificationListenerService
import android.service.notification.StatusBarNotification
import org.json.JSONObject
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.regex.Pattern

class DriveNotificationListener : NotificationListenerService() {

    companion object {
        const val BROADCAST_HIPASS_DETECTED = "com.drivelog.app.HIPASS_DETECTED"
        const val EXTRA_HIPASS_JSON = "hipass_json"
        private val AMOUNT_PATTERN = Pattern.compile("([0-9]{1,3}(?:,[0-9]{3})+|[0-9]+)\\s*원")
    }

    override fun onNotificationPosted(sbn: StatusBarNotification?) {
        if (sbn == null) return
        if (sbn.packageName == applicationContext.packageName) return
        if (!DrivePrefs.isHipassAutoEnabled(this)) return

        val extras = sbn.notification?.extras ?: return
        val title = extras.getCharSequence(Notification.EXTRA_TITLE)?.toString()?.trim() ?: ""
        val text = extras.getCharSequence(Notification.EXTRA_TEXT)?.toString()?.trim() ?: ""
        val bigText = extras.getCharSequence(Notification.EXTRA_BIG_TEXT)?.toString()?.trim() ?: ""
        val combined = listOf(title, text, bigText).filter { it.isNotBlank() }.joinToString(" ")
        if (combined.isBlank()) return

        // 승인 취소/거절/실패 제외
        if (combined.contains("취소") || combined.contains("거절") || combined.contains("실패")) return

        // 1. 하이패스 / 고속도로 통행료 키워드 확인
        val isHipass = combined.contains("고속도로 통행료") ||
            combined.contains("고속도로통행료") ||
            combined.contains("하이패스") ||
            combined.contains("한국도로공사")

        // 2. 공영주차장 / 지갑없는 주차장 결제 키워드 확인 (단순 입차 안내 오탐 방지)
        val hasParkingKeyword = combined.contains("지갑없는 주차장") ||
            combined.contains("지갑없는주차장") ||
            combined.contains("공영주차장") ||
            combined.contains("주차요금") ||
            combined.contains("주차 요금") ||
            combined.contains("주차정산") ||
            combined.contains("주차 정산")
        val hasPaymentAction = combined.contains("결제") ||
            combined.contains("승인") ||
            combined.contains("정산") ||
            combined.contains("출차") ||
            combined.contains("납부") ||
            combined.contains("출금")
        val isParking = !isHipass && hasParkingKeyword && hasPaymentAction

        if (!isHipass && !isParking) return

        val matcher = AMOUNT_PATTERN.matcher(combined)
        if (!matcher.find()) return
        val rawNum = matcher.group(1)?.replace(",", "") ?: return
        val amount = rawNum.toIntOrNull() ?: return
        if (amount <= 0) return

        val postMs = if (sbn.postTime > 0) sbn.postTime else System.currentTimeMillis()
        val dateStr = SimpleDateFormat("yyyy-MM-dd", Locale.KOREA).format(Date(postMs))
        val minuteBucket = postMs / 60000L
        val kindPrefix = if (isParking) "parking" else "hipass"
        val dedupHash = "${kindPrefix}_${minuteBucket}_${amount}"
        val id = "${kindPrefix}_${postMs}_${amount}"
        val entryTitle = if (isParking) "주차비" else "통행료·하이패스"
        val memoSnippet = if (combined.length > 80) combined.substring(0, 80) + "…" else combined

        val item = JSONObject().apply {
            put("id", id)
            put("date", dateStr)
            put("title", entryTitle)
            put("totalCost", amount)
            put("memo", "알림 자동 인식 · $memoSnippet")
            put("dedupHash", dedupHash)
            put("createdAt", postMs)
        }

        val added = DrivePrefs.appendPendingHipass(this, item)
        if (added) {
            val intent = Intent(BROADCAST_HIPASS_DETECTED).apply {
                setPackage(packageName)
                putExtra(EXTRA_HIPASS_JSON, item.toString())
            }
            sendBroadcast(intent)
        }
    }
}
