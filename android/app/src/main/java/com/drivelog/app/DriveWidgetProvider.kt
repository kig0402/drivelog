package com.drivelog.app

import android.app.PendingIntent
import android.appwidget.AppWidgetManager
import android.appwidget.AppWidgetProvider
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.widget.RemoteViews
import java.text.NumberFormat
import java.util.Locale
import kotlin.math.roundToLong

class DriveWidgetProvider : AppWidgetProvider() {

    companion object {
        const val ACTION_WIDGET_REFRESH = "com.drivelog.app.ACTION_WIDGET_REFRESH"

        fun formatKm(km: Double): String {
            val safe = if (km.isFinite() && km > 0.0) km else 0.0
            return if (safe >= 100.0) {
                NumberFormat.getNumberInstance(Locale.KOREA).format(safe.roundToLong())
            } else {
                String.format(Locale.US, "%.1f", safe)
            }
        }

        fun updateAll(context: Context) {
            val mgr = AppWidgetManager.getInstance(context)
            val ids = mgr.getAppWidgetIds(ComponentName(context, DriveWidgetProvider::class.java))
            if (ids.isNotEmpty()) {
                for (id in ids) {
                    updateOne(context, mgr, id)
                }
            }
        }

        private fun updateOne(context: Context, mgr: AppWidgetManager, widgetId: Int) {
            val stats = DrivePrefs.loadWidgetStats(context)
            val views = RemoteViews(context.packageName, R.layout.widget_drive_bar)

            views.setTextViewText(R.id.widgetValToday, formatKm(stats.todayKm))
            views.setTextViewText(R.id.widgetValWeek, formatKm(stats.weekKm))
            views.setTextViewText(R.id.widgetValMonth, formatKm(stats.monthKm))

            val openIntent = Intent(context, MainActivity::class.java).apply {
                flags = Intent.FLAG_ACTIVITY_NEW_TASK or
                    Intent.FLAG_ACTIVITY_CLEAR_TOP or
                    Intent.FLAG_ACTIVITY_SINGLE_TOP
            }
            val openPi = PendingIntent.getActivity(
                context,
                2001,
                openIntent,
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
            )
            views.setOnClickPendingIntent(R.id.widgetDriveRoot, openPi)

            mgr.updateAppWidget(widgetId, views)
        }
    }

    override fun onUpdate(
        context: Context,
        appWidgetManager: AppWidgetManager,
        appWidgetIds: IntArray
    ) {
        super.onUpdate(context, appWidgetManager, appWidgetIds)
        updateAll(context)
    }

    override fun onReceive(context: Context, intent: Intent) {
        super.onReceive(context, intent)
        when (intent.action) {
            ACTION_WIDGET_REFRESH,
            Intent.ACTION_DATE_CHANGED,
            Intent.ACTION_TIME_CHANGED,
            Intent.ACTION_TIMEZONE_CHANGED -> updateAll(context)
        }
    }
}
