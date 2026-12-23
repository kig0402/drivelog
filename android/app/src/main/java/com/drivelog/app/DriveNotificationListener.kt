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

        // 취소/거절/실패 및 광고성 혜택 알림 제외
        val ignoreWords = listOf("취소", "거절", "실패", "(광고)", "[광고]", "이벤트", "쿠폰", "혜택안내", "할인안내")
        if (ignoreWords.any { combined.contains(it) }) return

        val matcher = AMOUNT_PATTERN.matcher(combined)
        if (!matcher.find()) return
        val rawNum = matcher.group(1)?.replace(",", "") ?: return
        val amount = rawNum.toIntOrNull() ?: return
        if (amount <= 0 || amount > 20_000_000) return

        // 카테고리 및 대표 상호/항목 판별
        var category = ""
        var entryTitle = ""

        // 1. 하이패스 / 고속도로 통행료 (신한카드 등)
        val isHipass = combined.contains("고속도로 통행료") ||
            combined.contains("고속도로통행료") ||
            combined.contains("하이패스") ||
            combined.contains("한국도로공사")
        if (isHipass) {
            category = "other"
            entryTitle = "통행료·하이패스"
        }

        // 2. 공영주차장 / 지갑없는 주차장 (카카오톡 등)
        if (category.isEmpty()) {
            val hasParkingKeyword = combined.contains("지갑없는 주차장") ||
                combined.contains("지갑없는주차장") ||
                combined.contains("공영주차장") ||
                combined.contains("주차요금") ||
                combined.contains("주차 요금") ||
                combined.contains("주차정산") ||
                combined.contains("주차 정산")
            val hasPayAction = combined.contains("결제") ||
                combined.contains("승인") ||
                combined.contains("정산") ||
                combined.contains("출차") ||
                combined.contains("납부") ||
                combined.contains("출금")
            if (hasParkingKeyword && hasPayAction) {
                category = "other"
                entryTitle = "주차비"
            }
        }

        // 3. 자동차검사 · 자동차세 · 자동차보험 (비씨카드 등 결제 알림)
        if (category.isEmpty()) {
            if (combined.contains("한국교통안전공단") || combined.contains("자동차검사") || combined.contains("자동차 검사")) {
                category = "other"
                entryTitle = "자동차 검사비"
            } else if (combined.contains("자동차세")) {
                category = "other"
                entryTitle = "자동차세"
            } else if (combined.contains("자동차보험") || combined.contains("다이렉트자동차") || combined.contains("다이렉트 자동차")) {
                category = "other"
                entryTitle = "자동차 보험료"
            }
        }

        // 결제/승인 알림 여부 확인 (일반 대화/안내 문구 오탐 방지)
        val isPaymentMsg = combined.contains("승인") ||
            combined.contains("결제") ||
            combined.contains("일시불") ||
            combined.contains("할부") ||
            combined.contains("체크") ||
            combined.contains("출금") ||
            combined.contains("이용")

        // 4. 주유소
        if (category.isEmpty() && isPaymentMsg) {
            val fuelBrands = listOf(
                "GS칼텍스" to "GS칼텍스",
                "SK에너지" to "SK에너지",
                "SK주유소" to "SK주유소",
                "S-OIL" to "S-OIL",
                "에쓰오일" to "S-OIL",
                "HD현대오일뱅크" to "HD현대오일뱅크",
                "현대오일뱅크" to "현대오일뱅크",
                "알뜰주유소" to "알뜰주유소",
                "셀프주유" to "주유소",
                "주유소" to "주유소"
            )
            for ((kw, label) in fuelBrands) {
                if (combined.contains(kw, ignoreCase = true)) {
                    category = "fuel"
                    entryTitle = label
                    break
                }
            }
        }

        // 5. 정비소 (오토큐, 블루핸즈, 타이어, 카센터 등)
        if (category.isEmpty() && isPaymentMsg) {
            val maintKeywords = listOf(
                "오토큐" to "기아 오토큐",
                "블루핸즈" to "블루핸즈",
                "스피드메이트" to "스피드메이트",
                "공임나라" to "공임나라",
                "티스테이션" to "티스테이션",
                "타이어프로" to "타이어프로",
                "타이어뱅크" to "타이어뱅크",
                "타이어픽" to "타이어픽",
                "자동차정비" to "자동차정비",
                "카센터" to "카센터"
            )
            for ((kw, label) in maintKeywords) {
                if (combined.contains(kw, ignoreCase = true)) {
                    category = "maint"
                    entryTitle = label
                    break
                }
            }
        }

        // 6. 세차장
        if (category.isEmpty() && isPaymentMsg) {
            val washKeywords = listOf(
                "워시존" to "워시존",
                "워시홀릭" to "워시홀릭",
                "컴인워시" to "컴인워시",
                "노터치세차" to "노터치세차",
                "셀프세차" to "셀프세차",
                "손세차" to "손세차",
                "자동세차" to "자동세차",
                "세차장" to "세차장",
                "디테일링" to "디테일링"
            )
            for ((kw, label) in washKeywords) {
                if (combined.contains(kw, ignoreCase = true)) {
                    category = "wash"
                    entryTitle = label
                    break
                }
            }
        }

        if (category.isEmpty()) return

        val postMs = if (sbn.postTime > 0) sbn.postTime else System.currentTimeMillis()
        val dateStr = SimpleDateFormat("yyyy-MM-dd", Locale.KOREA).format(Date(postMs))
        val minuteBucket = postMs / 60000L
        val dedupHash = "${category}_${minuteBucket}_${amount}"
        val id = "${category}_${postMs}_${amount}"
        val memoSnippet = if (combined.length > 80) combined.substring(0, 80) + "…" else combined

        val item = JSONObject().apply {
            put("id", id)
            put("category", category)
            put("date", dateStr)
            put("title", entryTitle)
            put("totalCost", amount)
            put("memo", "결제 알림 자동 인식 · $memoSnippet")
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
