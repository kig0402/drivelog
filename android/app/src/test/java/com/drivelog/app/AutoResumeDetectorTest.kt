package com.drivelog.app

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * 드라이브로그 v1.0.50 — 일시정지 중 20km/h 이상 자동 재개 판정 테스트.
 * 규칙: 일시정지는 사용자가 직접 누른 경우에만, 재개는 20km/h 이상 연속 확인 시에만 자동.
 */
class AutoResumeDetectorTest {

    private val originLat = 35.5699
    private val originLng = 129.3359

    /** 위도 +1도 ≈ 111,195m (테스트용 단순 이동 좌표) */
    private fun north(meters: Double): Double = originLat + meters / 111_195.0

    private fun fix(
        timeMs: Long,
        lat: Double = originLat,
        lng: Double = originLng,
        speedKmh: Double? = null,
        accuracyM: Float? = 5f
    ): AutoResumeDetector.Fix = AutoResumeDetector.Fix(
        lat = lat,
        lng = lng,
        timeMs = timeMs,
        hasSpeed = speedKmh != null,
        speedMps = if (speedKmh != null) (speedKmh / 3.6).toFloat() else 0f,
        hasAccuracy = accuracyM != null,
        accuracyMeters = accuracyM ?: 0f
    )

    @Test
    fun stationaryZeroSpeed_neverTriggers() {
        val d = AutoResumeDetector()
        var lat = originLat
        for (i in 0 until 20) {
            val t = 10_000L + i * 3000L
            val decision = d.offer(fix(t, lat = lat, speedKmh = 0.0))
            assertEquals(AutoResumeDetector.Decision.BELOW_THRESHOLD, decision)
            lat = north(i * 0.4) // 정차 중 미세한 GPS 떨림
        }
        assertEquals(0, d.streak)
        assertEquals(null, d.triggerFix)
    }

    @Test
    fun slowCrawl15kmh_neverTriggers() {
        val d = AutoResumeDetector()
        var t = 10_000L
        var meters = 0.0
        for (i in 0 until 10) {
            val decision = d.offer(fix(t, lat = north(meters), speedKmh = 15.0))
            assertEquals(AutoResumeDetector.Decision.BELOW_THRESHOLD, decision)
            meters += 12.5 // 15km/h × 3초
            t += 3000L
        }
        assertEquals(null, d.triggerFix)
    }

    @Test
    fun singleGpsSpike30kmhThenStationary_doesNotTrigger() {
        val d = AutoResumeDetector()
        // 튐 1회: 30km/h
        val first = d.offer(fix(10_000L, lat = north(0.0), speedKmh = 30.0))
        assertEquals(AutoResumeDetector.Decision.HIT, first)
        assertEquals(1, d.streak)
        // 곧바로 0km/h (정차) → 연속 카운트 초기화
        val second = d.offer(fix(13_000L, lat = north(25.0), speedKmh = 0.0))
        assertEquals(AutoResumeDetector.Decision.BELOW_THRESHOLD, second)
        assertEquals(0, d.streak)
        assertEquals(null, d.triggerFix)
        // 이후 계속 정차
        assertFalse(d.offer(fix(16_000L, lat = north(25.2), speedKmh = 0.0)) == AutoResumeDetector.Decision.TRIGGER)
    }

    @Test
    fun singleSpikeThenSlow_doesNotTrigger() {
        val d = AutoResumeDetector()
        assertEquals(AutoResumeDetector.Decision.HIT, d.offer(fix(10_000L, speedKmh = 35.0)))
        assertEquals(AutoResumeDetector.Decision.BELOW_THRESHOLD, d.offer(fix(13_000L, speedKmh = 12.0)))
        assertEquals(AutoResumeDetector.Decision.HIT, d.offer(fix(16_000L, speedKmh = 35.0))) // 다시 튐 1회
        assertEquals(null, d.triggerFix)
    }

    @Test
    fun poorAccuracy80m_30kmh_isIgnored() {
        val d = AutoResumeDetector()
        for (i in 0 until 6) {
            val decision = d.offer(fix(10_000L + i * 3000L, lat = north(i * 30.0), speedKmh = 30.0, accuracyM = 80f))
            assertEquals(AutoResumeDetector.Decision.IGNORED, decision)
        }
        assertEquals(0, d.streak)
        assertEquals(null, d.triggerFix)
    }

    @Test
    fun poorAccuracyBetweenGoodHits_doesNotCountOrBreak() {
        val d = AutoResumeDetector()
        assertEquals(AutoResumeDetector.Decision.HIT, d.offer(fix(10_000L, speedKmh = 25.0, accuracyM = 10f)))
        assertEquals(AutoResumeDetector.Decision.IGNORED, d.offer(fix(10_500L, speedKmh = 40.0, accuracyM = 90f)))
        assertEquals(1, d.streak)
        // 1.5초 이상 간격으로 두 번째 유효 고속 확인 → 트리거
        assertEquals(AutoResumeDetector.Decision.TRIGGER, d.offer(fix(13_000L, speedKmh = 26.0, accuracyM = 10f)))
    }

    @Test
    fun accuracyExactly35m_isAccepted() {
        val d = AutoResumeDetector()
        assertEquals(AutoResumeDetector.Decision.HIT, d.offer(fix(10_000L, speedKmh = 22.0, accuracyM = 35f)))
        assertEquals(AutoResumeDetector.Decision.TRIGGER, d.offer(fix(13_000L, speedKmh = 22.0, accuracyM = 35f)))
    }

    @Test
    fun twentyKmhTwiceConsecutive_triggersAutoResume() {
        val d = AutoResumeDetector()
        val f1 = fix(10_000L, lat = north(0.0), speedKmh = 20.0)
        val f2 = fix(13_000L, lat = north(16.7), speedKmh = 20.0) // 3초에 16.7m = 20km/h
        assertEquals(AutoResumeDetector.Decision.HIT, d.offer(f1))
        assertEquals(AutoResumeDetector.Decision.TRIGGER, d.offer(f2))
        assertNotNull(d.triggerFix)
        assertEquals(f2, d.triggerFix)
        assertEquals(20.0, d.lastSpeedKmh, 0.001)
        // 트리거 후 카운트 초기화(중복 트리거 없음)
        assertEquals(0, d.streak)
    }

    @Test
    fun justBelowThreshold19kmh_neverTriggers() {
        val d = AutoResumeDetector()
        for (i in 0 until 8) {
            val dec = d.offer(fix(10_000L + i * 3000L, speedKmh = 19.0))
            assertEquals(AutoResumeDetector.Decision.BELOW_THRESHOLD, dec)
        }
        assertEquals(null, d.triggerFix)
    }

    @Test
    fun nearSimultaneousHitsWithinMinSpan_waitForConfirmedSpan() {
        val d = AutoResumeDetector()
        // 0.5초 간격 두 샘플은 아직 확인 간격(1.5초) 미달 → HIT 유지
        assertEquals(AutoResumeDetector.Decision.HIT, d.offer(fix(10_000L, speedKmh = 30.0)))
        assertEquals(AutoResumeDetector.Decision.HIT, d.offer(fix(10_500L, speedKmh = 30.0)))
        assertEquals(null, d.triggerFix)
        // 1.5초 이상 지난 세 번째 확인에서 트리거
        assertEquals(AutoResumeDetector.Decision.TRIGGER, d.offer(fix(11_600L, speedKmh = 30.0)))
    }

    @Test
    fun staleStreakBeyondGap_isNotCarriedOver() {
        val d = AutoResumeDetector()
        assertEquals(AutoResumeDetector.Decision.HIT, d.offer(fix(10_000L, speedKmh = 30.0)))
        // 15초 뒤(> 10초 허용 간격) 두 번째 고속 샘플은 새 연속 1회로 취급
        assertEquals(AutoResumeDetector.Decision.HIT, d.offer(fix(25_000L, speedKmh = 30.0)))
        assertEquals(null, d.triggerFix)
        assertEquals(AutoResumeDetector.Decision.TRIGGER, d.offer(fix(28_000L, speedKmh = 30.0)))
    }

    @Test
    fun noReportedSpeed_fallsBackToDistanceOverTime() {
        val d = AutoResumeDetector()
        // 속도 필드 없음(0) → 첫 좌표는 기준점으로만 저장
        assertEquals(AutoResumeDetector.Decision.BELOW_THRESHOLD, d.offer(fix(10_000L, lat = north(0.0), speedKmh = null)))
        // 3초 동안 25m 이동 ≈ 30km/h → 연속 1회
        assertEquals(AutoResumeDetector.Decision.HIT, d.offer(fix(13_000L, lat = north(25.0), speedKmh = null)))
        // 다시 3초 동안 25m ≈ 30km/h → 연속 2회 확인 → 트리거
        assertEquals(AutoResumeDetector.Decision.TRIGGER, d.offer(fix(16_000L, lat = north(50.0), speedKmh = null)))
        assertNotNull(d.triggerFix)
    }

    @Test
    fun fallbackImplausibleJumpOver180kmh_isIgnored() {
        val d = AutoResumeDetector()
        assertEquals(AutoResumeDetector.Decision.HIT, d.offer(fix(10_000L, lat = north(0.0), speedKmh = 22.0)))
        // 3초에 500m ≈ 600km/h → 비현실적 점프, 무시하고 연속 카운트 초기화
        val jump = d.offer(fix(13_000L, lat = north(500.0), speedKmh = null))
        assertEquals(AutoResumeDetector.Decision.IGNORED, jump)
        assertEquals(0, d.streak)
        assertEquals(null, d.triggerFix)
        // 기준점도 튄 좌표로 바뀌지 않아야 한다 (원래 north(0) 기준 유지)
        // north(0)→north(33.5) 9초 = 13km/h → BELOW, 만약 north(500)이 기준이 됐다면 280km/h 점프로 IGNORED
        assertEquals(AutoResumeDetector.Decision.BELOW_THRESHOLD, d.offer(fix(19_000L, lat = north(33.5), speedKmh = null)))
    }

    @Test
    fun reportedZeroSpeed_isTrustedOverDistanceSpikeReturn() {
        val d = AutoResumeDetector()
        // 1회 튐(30km/h, 위치가 25m 앞으로 튄 것처럼 보고) → 다음 좌표는 정차(보고 속도 0)
        // 보고 속도 0을 신뢰하므로 거리로 다시 고속처럼 계산하지 않는다
        assertEquals(AutoResumeDetector.Decision.HIT, d.offer(fix(10_000L, lat = north(0.0), speedKmh = 30.0)))
        assertEquals(AutoResumeDetector.Decision.BELOW_THRESHOLD, d.offer(fix(13_000L, lat = north(25.0), speedKmh = 0.0)))
        assertEquals(0, d.streak)
        assertEquals(null, d.triggerFix)
    }

    @Test
    fun reportedSpeedTakesPriorityOverDistance() {
        val d = AutoResumeDetector()
        // 거리상으로는 3초에 100m(120km/h)지만 보고 속도가 10km/h → 보고 속도 우선, 트리거 없음
        assertEquals(AutoResumeDetector.Decision.BELOW_THRESHOLD, d.offer(fix(10_000L, lat = north(0.0), speedKmh = 10.0)))
        assertEquals(AutoResumeDetector.Decision.BELOW_THRESHOLD, d.offer(fix(13_000L, lat = north(8.3), speedKmh = 10.0)))
        assertEquals(null, d.triggerFix)
    }

    @Test
    fun afterResumeStationaryZeroSpeed_neverAutoPauses() {
        val d = AutoResumeDetector()
        // 정차 → 20km/h 확인 → 자동 재개 트리거
        assertEquals(AutoResumeDetector.Decision.HIT, d.offer(fix(10_000L, lat = north(0.0), speedKmh = 21.0)))
        assertEquals(AutoResumeDetector.Decision.TRIGGER, d.offer(fix(13_000L, lat = north(17.5), speedKmh = 21.0)))
        // 재개 후 서비스는 판정기를 리셋하고 정상 주행 수집으로 돌아간다(자동 일시정지 없음)
        d.reset()
        for (i in 0 until 10) {
            val dec = d.offer(fix(16_000L + i * 3000L, lat = north(17.5), speedKmh = 0.0))
            assertEquals(AutoResumeDetector.Decision.BELOW_THRESHOLD, dec)
        }
        assertEquals(null, d.triggerFix)
        // 판정기는 일시정지 같은 상태를 갖지 않는다 — 0km/h는 언제나 '기준 미만'일 뿐이다
        assertEquals(0, d.streak)
    }

    @Test
    fun pausedMsSettledExactly_andResumeDistanceJumpIsZeroFromTriggerFix() {
        val d = AutoResumeDetector()
        // 10:00:00 시작, 12:00(120초) 주행 후 일시정지
        val pausedMsTotalBefore = 0L
        val pausedAtMs = 100_000L
        // 정차 중 30초 + 서행으로 60m 이동(20km/h 미만 → 기록·트리거 없음)
        assertEquals(AutoResumeDetector.Decision.BELOW_THRESHOLD, d.offer(fix(115_000L, lat = north(20.0), speedKmh = 6.0)))
        assertEquals(AutoResumeDetector.Decision.BELOW_THRESHOLD, d.offer(fix(125_000L, lat = north(40.0), speedKmh = 8.0)))
        assertEquals(null, d.triggerFix)
        // 160초에 가속: 20km/h 이상 연속 2회(133초, 136초) → 트리거
        val hit1 = fix(133_000L, lat = north(50.0), speedKmh = 25.0)
        val hit2 = fix(136_000L, lat = north(70.0), speedKmh = 27.0)
        assertEquals(AutoResumeDetector.Decision.HIT, d.offer(hit1))
        assertEquals(AutoResumeDetector.Decision.TRIGGER, d.offer(hit2))
        assertEquals(hit2, d.triggerFix)

        // 재개 시점(136초)에 진행 중이던 일시정지 36초가 정확히 정산된다
        val settled = AutoResumeDetector.settlePausedMs(pausedMsTotalBefore, pausedAtMs, 136_000L)
        assertEquals(36_000L, settled)
        // pausedAtMs가 0이면(이미 정산됨) 그대로 유지
        assertEquals(settled, AutoResumeDetector.settlePausedMs(settled, 0L, 200_000L))

        // 재개 직후 첫 정상 좌표(트리거 좌표에서 14m 앞) → 일시정지 중 이동분(70m)이 아니라 14m만 누적
        val next = fix(138_000L, lat = north(84.0), speedKmh = 25.0)
        val jump = AutoResumeDetector.haversineMeters(
            d.triggerFix!!.lat, d.triggerFix!!.lng, next.lat, next.lng
        )
        assertEquals(14.0, jump, 0.5)
        val wouldBeJumpFromPausePoint = AutoResumeDetector.haversineMeters(
            north(0.0), originLng, next.lat, next.lng
        )
        assertTrue("일시정지 중 이동분(${wouldBeJumpFromPausePoint}m)이 거리로 튀지 않는다", jump < 20.0 && wouldBeJumpFromPausePoint > 60.0)
    }
}
