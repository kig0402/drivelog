package com.drivelog.app

import kotlin.math.atan2
import kotlin.math.cos
import kotlin.math.sin
import kotlin.math.sqrt

/**
 * 드라이브로그 v1.0.50 — 일시정지 중 자동 재개 판정 (순수 Kotlin, 안드로이드 의존성 없음).
 *
 * 사용자가 직접 누른 일시정지는 그대로 두고(자동 일시정지 없음), 일시정지 상태에서 차량이
 * 20km/h 이상으로 움직인다고 연속으로 확인되면 주행 기록을 자동으로 재개한다.
 *
 * - 정확도가 나쁜 좌표(기본 35m 초과)는 무시한다.
 * - 속도는 location.hasSpeed() 값을 우선 사용하고, 없거나 0 이하이면 직전 유효 좌표와의
 *   거리/시간으로 보조 계산한다. 보조 계산이 180km/h를 넘는 비현실적 점프는 GPS 튐으로 보고 무시한다.
 * - 20km/h 이상이 연속 confirmSamples(기본 2)회, 최소 minConfirmSpanMs(기본 1.5초) 간격으로
 *   확인되어야 트리거한다(단발 스파이크 1회로 풀리지 않게).
 * - 트리거 후에는 [triggerFix]가 마지막으로 20km/h 이상을 확인한 좌표다. 서비스는 재개 직후
 *   이 좌표를 새 기준점(lastAcceptedLocation)으로 삼아 정차·일시정지 중 이동분이 거리로 튀지 않게 한다.
 */
class AutoResumeDetector(
    private val speedThresholdKmh: Double = DEFAULT_SPEED_THRESHOLD_KMH,
    private val maxAccuracyMeters: Double = DEFAULT_MAX_ACCURACY_METERS,
    private val confirmSamples: Int = DEFAULT_CONFIRM_SAMPLES,
    private val minConfirmSpanMs: Long = DEFAULT_MIN_CONFIRM_SPAN_MS,
    private val maxSampleGapMs: Long = DEFAULT_MAX_SAMPLE_GAP_MS,
    private val maxPlausibleSpeedKmh: Double = DEFAULT_MAX_PLAUSIBLE_SPEED_KMH
) {
    enum class Decision { IGNORED, BELOW_THRESHOLD, HIT, TRIGGER }

    /** 안드로이드 Location 에서 판정에 필요한 값만 옮긴 순수 데이터 */
    data class Fix(
        val lat: Double,
        val lng: Double,
        val timeMs: Long,
        val hasSpeed: Boolean = false,
        val speedMps: Float = 0f,
        val hasAccuracy: Boolean = false,
        val accuracyMeters: Float = 0f
    )

    /** 현재 연속으로 20km/h 이상을 확인한 횟수 */
    var streak: Int = 0
        private set

    /** 마지막으로 판정에 사용한 속도(km/h). 트리거 직후 현재 속도 표시에도 쓴다. */
    var lastSpeedKmh: Double = 0.0
        private set

    /** 트리거를 일으킨 좌표(자동 재개 직후의 새 기준점) */
    var triggerFix: Fix? = null
        private set

    private var firstHitTimeMs: Long = 0L
    private var lastHitTimeMs: Long = 0L
    private var prevValid: Fix? = null

    fun reset() {
        streak = 0
        lastSpeedKmh = 0.0
        triggerFix = null
        firstHitTimeMs = 0L
        lastHitTimeMs = 0L
        prevValid = null
    }

    fun offer(fix: Fix): Decision {
        // 1. 정확도가 나쁜 좌표는 판정에 쓰지 않고 무시한다(연속 카운트도 건드리지 않음).
        if (fix.hasAccuracy && fix.accuracyMeters > 0f && fix.accuracyMeters > maxAccuracyMeters) {
            return Decision.IGNORED
        }

        val prev = prevValid
        val speedKmh: Double
        // 속도 필드가 있으면 그 값을 우선 신뢰한다(0 포함 — 정차 중인데 직전 GPS 튐 좌표와의
        // 거리로 다시 고속처럼 보이는 '되튐'을 막기 위함). 필드가 없거나 음수(미제공)일 때만
        // 직전 유효 좌표와의 거리/시간으로 보조 계산한다.
        val reportedOk = fix.hasSpeed && !fix.speedMps.isNaN() && fix.speedMps >= 0f
        if (reportedOk) {
            speedKmh = fix.speedMps.toDouble() * 3.6
        } else if (prev != null) {
            val dtSec = (fix.timeMs - prev.timeMs) / 1000.0
            if (dtSec <= 0.0) return Decision.IGNORED
            val distM = haversineMeters(prev.lat, prev.lng, fix.lat, fix.lng)
            val calcKmh = (distM / dtSec) * 3.6
            if (calcKmh > maxPlausibleSpeedKmh) {
                // 비현실적 점프(GPS 튐) → 기준점·연속 카운트 모두 초기화하고 무시
                streak = 0
                firstHitTimeMs = 0L
                lastHitTimeMs = 0L
                lastSpeedKmh = 0.0
                return Decision.IGNORED
            }
            speedKmh = calcKmh
        } else {
            // 보고 속도도 없고 비교할 직전 좌표도 없으면 첫 기준점으로만 저장한다.
            prevValid = fix
            streak = 0
            firstHitTimeMs = 0L
            lastHitTimeMs = 0L
            lastSpeedKmh = 0.0
            return Decision.BELOW_THRESHOLD
        }

        val nowMs = fix.timeMs
        // 오래전에 쌓인 연속 카운트는 이어 붙이지 않는다.
        if (streak > 0 && nowMs - lastHitTimeMs > maxSampleGapMs) {
            streak = 0
            firstHitTimeMs = 0L
        }

        prevValid = fix
        lastSpeedKmh = speedKmh

        if (speedKmh + SPEED_EPSILON_KMH >= speedThresholdKmh) {
            if (streak == 0) firstHitTimeMs = nowMs
            streak += 1
            lastHitTimeMs = nowMs
            val spanOk = (nowMs - firstHitTimeMs) >= minConfirmSpanMs
            if (streak >= confirmSamples && spanOk) {
                triggerFix = fix
                streak = 0
                firstHitTimeMs = 0L
                lastHitTimeMs = 0L
                return Decision.TRIGGER
            }
            return Decision.HIT
        }

        // 기준 미만의 유효한 좌표 → 연속 카운트 초기화 (자동 일시정지는 하지 않는다)
        streak = 0
        firstHitTimeMs = 0L
        lastHitTimeMs = 0L
        return Decision.BELOW_THRESHOLD
    }

    companion object {
        const val DEFAULT_SPEED_THRESHOLD_KMH = 20.0
        const val DEFAULT_MAX_ACCURACY_METERS = 35.0
        const val DEFAULT_CONFIRM_SAMPLES = 2
        const val DEFAULT_MIN_CONFIRM_SPAN_MS = 1500L
        const val DEFAULT_MAX_SAMPLE_GAP_MS = 10_000L
        const val DEFAULT_MAX_PLAUSIBLE_SPEED_KMH = 180.0
        private const val SPEED_EPSILON_KMH = 1e-3

        /** 재개 시점에 진행 중이던 일시정지 구간을 누적 일시정지 시간에 정산한다. */
        fun settlePausedMs(pausedMsTotal: Long, pausedAtMs: Long, nowMs: Long): Long {
            if (pausedAtMs <= 0L) return pausedMsTotal
            return pausedMsTotal + (nowMs - pausedAtMs).coerceAtLeast(0L)
        }

        fun haversineMeters(lat1: Double, lon1: Double, lat2: Double, lon2: Double): Double {
            val r = 6371000.0
            val dLat = Math.toRadians(lat2 - lat1)
            val dLon = Math.toRadians(lon2 - lon1)
            val a = sin(dLat / 2) * sin(dLat / 2) +
                cos(Math.toRadians(lat1)) * cos(Math.toRadians(lat2)) *
                sin(dLon / 2) * sin(dLon / 2)
            return 2 * r * atan2(sqrt(a), sqrt(1 - a))
        }
    }
}
