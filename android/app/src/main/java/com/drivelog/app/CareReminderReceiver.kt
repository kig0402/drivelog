package com.drivelog.app

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent

/**
 * v1.0.49: 소모품·케어 알림 리시버.
 *  - 매일 오전 09:00경 CareReminderHelper.ACTION_DAILY_CHECK: 7일 쿨다운 점검 후 필요 시 알림 1회.
 *  - 재부팅·시각/시간대 변경·앱 업데이트: 매일 알람 재등록.
 */
class CareReminderReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent?) {
        when (intent?.action) {
            CareReminderHelper.ACTION_DAILY_CHECK -> {
                try {
                    CareReminderHelper.runDailyCheck(context.applicationContext)
                } catch (_: Exception) {
                }
            }
            Intent.ACTION_BOOT_COMPLETED,
            Intent.ACTION_TIME_CHANGED,
            Intent.ACTION_TIMEZONE_CHANGED,
            Intent.ACTION_MY_PACKAGE_REPLACED -> {
                CareReminderHelper.ensureDailyAlarm(context.applicationContext)
            }
        }
    }
}
