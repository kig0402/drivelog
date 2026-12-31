package com.drivelog.app

import java.util.regex.Pattern

/**
 * 카드 승인·주유·정비·세차·하이패스·주차 알림(문자/RCS/앱 알림) 텍스트에서
 * 결제 정보를 추출하는 순수 파서. Android API에 의존하지 않으므로 JVM 단위 테스트로 검증한다.
 *
 * - 금액: "40,000원 사용"처럼 결제 동작이 붙은 금액을 우선 선택하고,
 *   "총누적 1,348,880원" / "잔액" / "한도" / "포인트" / "적립" 문맥의 금액은 제외한다.
 * - 주유소: 브랜드/키워드 매칭 + 본문에 단독 줄로 표시된 실제 상호명("우리들주유소")을 우선 사용.
 */
object PaymentNotificationParser {

    /** 신한카드 '간편 모바일 명세서' 안내 알림 중복 방지 시간(같은 문자 해시 기준 6시간). */
    const val STATEMENT_NOTICE_DEDUP_WINDOW_MS = 6 * 60 * 60 * 1000L

    private val STATEMENT_WHITESPACE_PATTERN = Regex("[\\s\\u00A0\\u200B]+")

    data class PaymentInfo(
        val category: String, // fuel | maint | wash | other
        val title: String,
        val amount: Int
    )

    private val AMOUNT_PATTERN = Pattern.compile("([0-9]{1,3}(?:,[0-9]{3})+|[0-9]+)[ \\t]*원")
    private val PAY_AMOUNT_PATTERN = Pattern.compile(
        "([0-9]{1,3}(?:,[0-9]{3})+|[0-9]+)[ \\t]*원[ \\t]*(?:사용|결제|승인|출금)"
    )
    private val EXCLUDE_CONTEXT_WORDS = listOf(
        "총누적", "누적", "잔액", "한도", "포인트", "마일리지", "적립", "사용가능", "이용가능", "잔여", "결제후"
    )

    private val HARD_IGNORE_WORDS = listOf("취소", "거절", "실패", "(광고)", "[광고]")
    private val SOFT_IGNORE_WORDS = listOf("이벤트", "쿠폰", "혜택안내", "할인안내")

    private val FUEL_KEYWORDS = listOf(
        "GS칼텍스", "칼텍스",
        "SK에너지", "SK주유소",
        "S-OIL", "S_OIL", "에스오일", "에쓰오일",
        "HD현대오일뱅크", "현대오일뱅크", "오일뱅크",
        "알뜰주유소",
        "농협주유", "NH주유",
        "셀프주유",
        "주유소", "주유",
        "석유"
    )
    private val SOIL_PATTERN = Pattern.compile("(?i)(^|[^A-Za-z])SOIL([^A-Za-z]|$)")

    private val FUEL_BRAND_LABELS = listOf(
        "GS칼텍스" to "GS칼텍스",
        "칼텍스" to "GS칼텍스",
        "SK에너지" to "SK에너지",
        "SK주유소" to "SK주유소",
        "S-OIL" to "S-OIL",
        "S_OIL" to "S-OIL",
        "에스오일" to "S-OIL",
        "에쓰오일" to "S-OIL",
        "HD현대오일뱅크" to "HD현대오일뱅크",
        "현대오일뱅크" to "현대오일뱅크",
        "오일뱅크" to "현대오일뱅크",
        "알뜰주유소" to "알뜰주유소",
        "농협주유" to "농협주유소",
        "NH주유" to "NH주유소",
        "셀프주유" to "주유소"
    )

    private val MAINT_KEYWORDS = listOf(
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

    private val WASH_KEYWORDS = listOf(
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

    private val FUEL_NAME_BLOCK_WORDS = listOf(
        "승인", "사용", "결제", "일시불", "할부", "누적", "잔액", "한도", "포인트", "적립",
        "취소", "거절", "실패", "Web발신", "확인된 발신번호", "오늘 지출", "카드 사용처"
    )
    private val GENERIC_FUEL_NAMES = setOf(
        "주유소", "주유", "셀프주유", "셀프주유소", "알뜰주유소", "농협주유소", "NH주유소", "충전소"
    )
    private val STANDALONE_FUEL_NAME_PATTERN = Pattern.compile(
        "^[가-힣A-Za-z0-9()·&._-][가-힣A-Za-z0-9()·&._ -]{1,28}(주유소|주유)$"
    )
    private val FUEL_NAME_TOKEN_PATTERN = Pattern.compile(
        "([가-힣A-Za-z0-9()·&._-]{1,20})[ \\t]*(주유소|주유)"
    )

    fun parse(rawText: String): PaymentInfo? {
        val text = rawText.trim()
        if (text.isEmpty()) return null
        if (isIgnored(text)) return null

        val amount = extractAmount(text) ?: return null
        val payment = isPaymentMessage(text)

        // 1. 하이패스 / 고속도로 통행료
        if (text.contains("고속도로 통행료") || text.contains("고속도로통행료") ||
            text.contains("하이패스") || text.contains("한국도로공사")
        ) {
            return PaymentInfo("other", "통행료·하이패스", amount)
        }

        // 2. 공영주차장 / 지갑없는 주차장
        val hasParkingKeyword = text.contains("지갑없는 주차장") || text.contains("지갑없는주차장") ||
            text.contains("공영주차장") || text.contains("주차요금") || text.contains("주차 요금") ||
            text.contains("주차정산") || text.contains("주차 정산")
        val hasParkAction = text.contains("결제") || text.contains("승인") || text.contains("정산") ||
            text.contains("출차") || text.contains("납부") || text.contains("출금")
        if (hasParkingKeyword && hasParkAction) {
            return PaymentInfo("other", "주차비", amount)
        }

        // 3. 자동차검사 · 자동차세 · 자동차보험
        if (text.contains("한국교통안전공단") || text.contains("자동차검사") || text.contains("자동차 검사")) {
            return PaymentInfo("other", "자동차 검사비", amount)
        }
        if (text.contains("자동차세")) {
            return PaymentInfo("other", "자동차세", amount)
        }
        if (text.contains("자동차보험") || text.contains("다이렉트자동차") || text.contains("다이렉트 자동차")) {
            return PaymentInfo("other", "자동차 보험료", amount)
        }

        // 카드 결제/승인 알림만 주유·정비·세차로 분류 (일반 안내/입금 문자 오탐 방지)
        if (!payment) return null

        // 4. 주유소
        if (isFuelText(text)) {
            val name = extractFuelStationName(text) ?: fuelBrandLabel(text)
            return PaymentInfo("fuel", name, amount)
        }

        // 5. 정비소
        for ((kw, label) in MAINT_KEYWORDS) {
            if (text.contains(kw, ignoreCase = true)) return PaymentInfo("maint", label, amount)
        }

        // 6. 세차장
        for ((kw, label) in WASH_KEYWORDS) {
            if (text.contains(kw, ignoreCase = true)) return PaymentInfo("wash", label, amount)
        }

        return null
    }

    /**
     * 신한카드 '간편 모바일 명세서' 도착 안내 감지.
     * 금액이 없는 명세서 안내 문자/알림도 잡아야 하므로 [parse]의 금액 필수 체크와 분리한다.
     * 텍스트에 '신한카드'와 '간편 모바일 명세서'(공백 변형 '간편모바일명세서' 포함)가 함께 있으면 true.
     */
    fun isShinhanStatementNotice(rawText: String): Boolean {
        if (rawText.isBlank()) return false
        val compact = rawText.replace(STATEMENT_WHITESPACE_PATTERN, "")
        return compact.contains("신한카드") && compact.contains("간편모바일명세서")
    }

    /** 명세서 안내 알림 중복 판정용 해시 (공백을 모두 제거한 본문 기준). */
    fun statementNoticeDedupHash(rawText: String): String {
        val compact = rawText.replace(STATEMENT_WHITESPACE_PATTERN, "")
        return Integer.toHexString(compact.hashCode())
    }

    /** 같은 해시의 명세서 알림이 [windowMs] 안에 이미 떴으면 true (중복 → 다시 띄우지 않음). */
    fun isStatementNoticeDuplicate(
        lastShownMs: Long,
        nowMs: Long,
        windowMs: Long = STATEMENT_NOTICE_DEDUP_WINDOW_MS
    ): Boolean {
        if (lastShownMs <= 0L || nowMs < lastShownMs) return false
        return nowMs - lastShownMs < windowMs
    }

    /** "해시@시각;해시@시각" 형식의 명세서 알림 표시 기록을 Map으로 읽는다. */
    fun parseStatementNoticeSeen(raw: String?): Map<String, Long> {
        val out = LinkedHashMap<String, Long>()
        (raw ?: "").split(';').forEach { entry ->
            val parts = entry.split('@')
            if (parts.size == 2 && parts[0].isNotBlank()) {
                val ts = parts[1].toLongOrNull() ?: return@forEach
                out[parts[0]] = ts
            }
        }
        return out
    }

    fun formatStatementNoticeSeen(seen: Map<String, Long>): String =
        seen.entries.joinToString(";") { "${it.key}@${it.value}" }

    /**
     * 명세서 알림 표시 기록을 갱신한다 (DrivePrefs가 저장).
     * 같은 해시가 [windowMs] 안에 이미 기록돼 있으면 (false, 정리된 기록) → 알림을 다시 띄우지 않는다.
     * 아니면 (true, 새 기록) → 이번에 알림을 띄운다.
     */
    fun recordStatementNoticeShown(
        rawSeen: String?,
        dedupHash: String,
        nowMs: Long,
        windowMs: Long = STATEMENT_NOTICE_DEDUP_WINDOW_MS
    ): Pair<Boolean, String> {
        if (dedupHash.isBlank()) return Pair(false, rawSeen ?: "")
        val kept = LinkedHashMap<String, Long>()
        parseStatementNoticeSeen(rawSeen).forEach { (k, ts) ->
            if (isStatementNoticeDuplicate(ts, nowMs, windowMs)) kept[k] = ts
        }
        val last = kept[dedupHash] ?: 0L
        if (isStatementNoticeDuplicate(last, nowMs, windowMs)) {
            return Pair(false, formatStatementNoticeSeen(kept))
        }
        kept[dedupHash] = nowMs
        return Pair(true, formatStatementNoticeSeen(kept))
    }

    /** 취소/거절/실패/광고 알림 차단. 광고성 단어는 승인·일시불 결제 근거가 없을 때만 차단한다. */
    fun isIgnored(text: String): Boolean {
        if (HARD_IGNORE_WORDS.any { text.contains(it) }) return true
        val hasApprovalEvidence = text.contains("승인") || text.contains("일시불")
        if (!hasApprovalEvidence && SOFT_IGNORE_WORDS.any { text.contains(it) }) return true
        return false
    }

    /** 카드 결제·승인 알림 여부. 계좌 입금 알림은 제외한다. */
    fun isPaymentMessage(text: String): Boolean {
        val hasStrong = text.contains("승인") || text.contains("일시불") || text.contains("결제") ||
            text.contains("할부") || text.contains("출금")
        val hasWeak = text.contains("사용") || text.contains("체크") || text.contains("이용")
        if (!hasStrong && !hasWeak) return false
        if (text.contains("입금") && !hasStrong) return false
        return true
    }

    /** 결제 금액 추출. "40,000원 사용" 우선, 누적·잔액·한도 등 문맥의 금액은 제외. */
    fun extractAmount(text: String): Int? {
        val payMatcher = PAY_AMOUNT_PATTERN.matcher(text)
        while (payMatcher.find()) {
            if (isExcludedAmountContext(text, payMatcher.start(), payMatcher.end())) continue
            val amount = parseAmount(payMatcher.group(1)) ?: continue
            if (amount in 1..20_000_000) return amount
        }
        val matcher = AMOUNT_PATTERN.matcher(text)
        while (matcher.find()) {
            if (isExcludedAmountContext(text, matcher.start(), matcher.end())) continue
            val amount = parseAmount(matcher.group(1)) ?: continue
            if (amount in 1..20_000_000) return amount
        }
        return null
    }

    private fun parseAmount(raw: String?): Int? =
        raw?.replace(",", "")?.trim()?.toIntOrNull()

    private fun isExcludedAmountContext(text: String, matchStart: Int, matchEnd: Int): Boolean {
        val prevNewline = text.lastIndexOf('\n', (matchStart - 1).coerceAtLeast(0))
        val lineStart = if (prevNewline < 0 || matchStart == 0) 0 else prevNewline + 1
        var lineEnd = text.indexOf('\n', matchEnd)
        if (lineEnd < 0) lineEnd = text.length
        val before = text.substring((matchStart - 10).coerceAtLeast(lineStart).coerceAtMost(matchStart), matchStart)
        val after = text.substring(matchEnd.coerceAtMost(lineEnd), (matchEnd + 6).coerceAtMost(lineEnd))
        val ctx = "$before $after"
        return EXCLUDE_CONTEXT_WORDS.any { ctx.contains(it) }
    }

    fun isFuelText(text: String): Boolean =
        FUEL_KEYWORDS.any { text.contains(it, ignoreCase = true) } || SOIL_PATTERN.matcher(text).find()

    /**
     * 주유소 실제 상호명 추출.
     * 카드 승인 문자는 가맹점 상호가 단독 줄("우리들주유소")로 오는 경우가 많아 그 줄을 우선 사용하고,
     * 없으면 문장 안의 "○○주유소" 토큰을 찾는다.
     */
    fun extractFuelStationName(text: String): String? {
        val lines = text.split('\n').map { it.trim() }.filter { it.isNotEmpty() }

        for (raw in lines) {
            val line = raw.trim(' ', '\t', '·', '-', '•')
            if (line.length !in 3..30) continue
            if (!STANDALONE_FUEL_NAME_PATTERN.matcher(line).matches()) continue
            if (FUEL_NAME_BLOCK_WORDS.any { line.contains(it) }) continue
            if (GENERIC_FUEL_NAMES.contains(line)) continue
            return line
        }

        for (raw in lines) {
            if (FUEL_NAME_BLOCK_WORDS.any { raw.contains(it) }) continue
            val m = FUEL_NAME_TOKEN_PATTERN.matcher(raw)
            while (m.find()) {
                val prefix = m.group(1) ?: ""
                val suffix = m.group(2) ?: ""
                val name = (prefix + suffix).trim()
                if (name.length < 3) continue
                if (GENERIC_FUEL_NAMES.contains(name)) continue
                if (prefix.isEmpty() || prefix.any { it.isDigit() }) continue
                return name
            }
        }
        return null
    }

    private fun fuelBrandLabel(text: String): String {
        for ((kw, label) in FUEL_BRAND_LABELS) {
            if (text.contains(kw, ignoreCase = true)) return label
        }
        if (SOIL_PATTERN.matcher(text).find()) return "S-OIL"
        return "주유소"
    }

}
