package com.drivelog.app

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class PaymentNotificationParserTest {

    private val bcRcsMessage = listOf(
        "비씨카드",
        "[Web발신] 확인된 발신번호",
        "농협BC(4131) 승인",
        "40,000원 사용",
        "권*구님",
        "일시불 12/28 15:48",
        "총누적 1,348,880원",
        "우리들주유소",
        "오늘 지출 한눈에 보기",
        "카드 사용처 확인"
    ).joinToString("\n")

    @Test
    fun `실제 비씨카드 RCS 문자에서 주유소 결제를 정확히 추출한다`() {
        val info = PaymentNotificationParser.parse(bcRcsMessage)
        assertTrue(info != null)
        assertEquals("fuel", info!!.category)
        assertEquals(40000, info.amount)
        assertEquals("우리들주유소", info.title)
    }

    @Test
    fun `총누적 금액이 결제 금액보다 먼저 나와도 결제 금액만 추출한다`() {
        val text = listOf(
            "비씨카드",
            "농협BC(4131) 승인",
            "총누적 1,348,880원",
            "일시불 12/28 15:48",
            "40,000원 사용",
            "우리들주유소"
        ).joinToString("\n")
        val info = PaymentNotificationParser.parse(text)
        assertTrue(info != null)
        assertEquals(40000, info!!.amount)
        assertEquals("fuel", info.category)
        assertEquals("우리들주유소", info.title)
    }

    @Test
    fun `누적 잔액 한도 포인트 문맥의 금액은 건너뛴다`() {
        assertEquals(40000, PaymentNotificationParser.extractAmount("총누적 1,348,880원\n40,000원 사용"))
        assertEquals(12000, PaymentNotificationParser.extractAmount("잔액 50,000원\n12,000원 결제 승인"))
        assertEquals(9000, PaymentNotificationParser.extractAmount("한도 1,000,000원\n포인트 3,000원 적립\n9,000원 승인"))
        assertNull(PaymentNotificationParser.extractAmount("총누적 1,348,880원\n잔액 500,000원"))
    }

    @Test
    fun `취소 거절 실패 광고 문자는 차단한다`() {
        assertNull(PaymentNotificationParser.parse("농협BC(4131) 승인\n40,000원 사용 취소\n우리들주유소"))
        assertNull(PaymentNotificationParser.parse("농협BC(4131) 승인\n40,000원 사용 거절\n우리들주유소"))
        assertNull(PaymentNotificationParser.parse("(광고) BC카드 40,000원 사용 이벤트"))
        assertNull(PaymentNotificationParser.parse("[광고] 주유소 40,000원 결제 쿠폰"))
        assertNull(PaymentNotificationParser.parse("이벤트 쿠폰 40,000원 사용"))
        assertFalse(PaymentNotificationParser.isIgnored("농협BC(4131) 승인\n40,000원 사용\n일시불"))
    }

    @Test
    fun `승인이나 일시불 결제 근거가 있으면 이벤트 안내 문구가 섞여도 통과시킨다`() {
        val text = "비씨카드 이벤트 안내\n농협BC(4131) 승인\n40,000원 사용\n일시불\n우리들주유소"
        assertFalse(PaymentNotificationParser.isIgnored(text))
        val info = PaymentNotificationParser.parse(text)
        assertTrue(info != null)
        assertEquals("fuel", info!!.category)
        assertEquals(40000, info.amount)
    }

    @Test
    fun `계좌 입금 문자는 카드 결제로 보지 않는다`() {
        assertFalse(PaymentNotificationParser.isPaymentMessage("○○농협 100,000원 입금\n권일구님"))
        assertTrue(PaymentNotificationParser.isPaymentMessage("농협BC(4131) 승인\n40,000원 사용\n일시불"))
        assertTrue(PaymentNotificationParser.isPaymentMessage("농협BC(4131) 40,000원 사용"))
    }

    @Test
    fun `하이패스 주차비 정비소 세차장 기존 인식 회귀 없음`() {
        val hipass = PaymentNotificationParser.parse("신한카드\n한국도로공사 고속도로 통행료\n1,200원 사용")
        assertEquals("other", hipass!!.category)
        assertEquals("통행료·하이패스", hipass.title)
        assertEquals(1200, hipass.amount)

        val parking = PaymentNotificationParser.parse("카카오페이\n지갑없는 주차장\n2,000원 결제 승인")
        assertEquals("other", parking!!.category)
        assertEquals("주차비", parking.title)
        assertEquals(2000, parking.amount)

        val maint = PaymentNotificationParser.parse("비씨카드\n기아 오토큐 울산점\n150,000원 승인\n일시불")
        assertEquals("maint", maint!!.category)
        assertEquals("기아 오토큐", maint.title)
        assertEquals(150000, maint.amount)

        val wash = PaymentNotificationParser.parse("비씨카드\n워시존 울산점\n10,000원 승인\n일시불")
        assertEquals("wash", wash!!.category)
        assertEquals("워시존", wash.title)
        assertEquals(10000, wash.amount)
    }

    @Test
    fun `주유소 브랜드와 실제 상호명을 구분해 추출한다`() {
        val gs = PaymentNotificationParser.parse("GS칼텍스 50,000원 주유 승인")
        assertEquals("fuel", gs!!.category)
        assertEquals("GS칼텍스", gs.title)
        assertEquals(50000, gs.amount)

        val soil = PaymentNotificationParser.parse("S-OIL 60,000원 결제 승인")
        assertEquals("fuel", soil!!.category)
        assertEquals("S-OIL", soil.title)

        val soil2 = PaymentNotificationParser.parse("에스오일 55,000원 사용")
        assertEquals("fuel", soil2!!.category)
        assertEquals("S-OIL", soil2.title)

        val nh = PaymentNotificationParser.parse("NH주유 45,000원 승인")
        assertEquals("fuel", nh!!.category)
        assertEquals("NH주유소", nh.title)

        val self = PaymentNotificationParser.parse("셀프주유 30,000원 승인")
        assertEquals("fuel", self!!.category)
        assertEquals("주유소", self.title)

        val named = PaymentNotificationParser.parse("농협BC(4131) 승인\n25,000원 사용\n일시불 12/28 10:11\nGS칼텍스 신천주유소")
        assertEquals("fuel", named!!.category)
        assertEquals("GS칼텍스 신천주유소", named.title)
        assertEquals(25000, named.amount)

        val withLabel = PaymentNotificationParser.parse("신한카드 승인 22,000원 사용\n가맹점: 대한민국주유소")
        assertEquals("fuel", withLabel!!.category)
        assertEquals("대한민국주유소", withLabel.title)
    }

    @Test
    fun `에너지라는 단어만 있는 비주유 결제는 주유소로 오탐하지 않는다`() {
        assertNull(PaymentNotificationParser.parse("한국전력공사 에너지 50,000원 결제 승인"))
        assertNull(PaymentNotificationParser.parse("한국에너지공단 30,000원 결제 승인"))
        assertNull(PaymentNotificationParser.parse("한국가스공사 30,000원 결제 승인"))
        assertFalse(PaymentNotificationParser.isFuelText("한국전력공사 에너지 이용요금"))
        assertTrue(PaymentNotificationParser.isFuelText("우리들주유소"))
    }

    @Test
    fun `중복 줄과 빈 줄이 섞여도 결과가 같다`() {
        val text = "비씨카드\n\n농협BC(4131)   승인\n40,000원 사용\n총누적 1,348,880원\n우리들주유소\n40,000원 사용\n"
        val info = PaymentNotificationParser.parse(text)
        assertEquals("fuel", info!!.category)
        assertEquals(40000, info.amount)
        assertEquals("우리들주유소", info.title)
    }
}
