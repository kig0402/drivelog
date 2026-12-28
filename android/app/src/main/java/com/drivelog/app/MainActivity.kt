package com.drivelog.app

import android.content.Intent
import android.content.res.Configuration
import android.graphics.Color
import android.os.Bundle
import android.view.View
import androidx.activity.OnBackPressedCallback
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import com.getcapacitor.BridgeActivity
import org.json.JSONObject

class MainActivity : BridgeActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        // Register custom Capacitor plugin BEFORE super.onCreate
        registerPlugin(DriveLogPlugin::class.java)
        super.onCreate(savedInstanceState)

        // 주유소·정비소·세차장 정차 알림 탭으로 앱이 열린 경우 대기 알림 저장 (WebView 준비 후 입력 모달 오픈)
        handlePlaceAlertIntent(intent)

        // Android back button / left-edge swipe: hand it to the WebView SPA history first
        // (see docs/app.js pushState/popstate: closes overlays and steps back through views).
        // Only when the WebView has nothing left to go back to, fall through to the system
        // default so the back gesture exits the app.
        val appWebView = bridge?.webView
        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                if (appWebView != null && appWebView.canGoBack()) {
                    appWebView.goBack()
                } else {
                    isEnabled = false
                    onBackPressedDispatcher.onBackPressed()
                    isEnabled = true
                }
            }
        })

        // Android 15 edge-to-edge: draw behind system bars once and apply exact single inset padding
        WindowCompat.setDecorFitsSystemWindows(window, false)
        val isNight = (resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK) ==
            Configuration.UI_MODE_NIGHT_YES
        applySystemBarAppearance(isNight)

        val rootView: View = findViewById(android.R.id.content)
        ViewCompat.setOnApplyWindowInsetsListener(rootView) { view, insets ->
            val bars = insets.getInsets(
                WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout()
            )
            val ime = insets.getInsets(WindowInsetsCompat.Type.ime())
            val bottomInset = maxOf(bars.bottom, ime.bottom)
            view.setPadding(bars.left, bars.top, bars.right, bottomInset)
            WindowInsetsCompat.CONSUMED
        }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        // 이미 앱이 열려 있을 때 정차 알림을 탭한 경우
        handlePlaceAlertIntent(intent)
    }

    private fun handlePlaceAlertIntent(intent: Intent?) {
        if (intent == null) return
        val type = intent.getStringExtra(DriveTrackingService.EXTRA_PLACE_TYPE) ?: return
        val name = intent.getStringExtra(DriveTrackingService.EXTRA_PLACE_NAME) ?: ""
        val date = intent.getStringExtra(DriveTrackingService.EXTRA_PLACE_DATE) ?: ""
        val ts = intent.getLongExtra(DriveTrackingService.EXTRA_PLACE_TS, System.currentTimeMillis())
        val lat = intent.getDoubleExtra(DriveTrackingService.EXTRA_PLACE_LAT, 0.0)
        val lng = intent.getDoubleExtra(DriveTrackingService.EXTRA_PLACE_LNG, 0.0)

        // 같은 인텐트가 다시 전달되어도 중복 처리되지 않도록 extra 제거
        intent.removeExtra(DriveTrackingService.EXTRA_PLACE_TYPE)

        val alert = JSONObject().apply {
            put("type", type)
            put("name", name)
            put("date", date)
            put("ts", ts)
            put("lat", lat)
            put("lng", lng)
        }
        DrivePrefs.setPendingPlaceAlert(this, alert)

        // WebView가 이미 떠 있으면(플러그인 리시버 등록됨) 즉시 입력 모달을 열도록 알린다.
        sendBroadcast(Intent(DriveTrackingService.BROADCAST_PLACE_ALERT_TAPPED).apply {
            setPackage(packageName)
        })
    }

    fun applySystemBarAppearance(isDark: Boolean) {
        runOnUiThread {
            val bgColor = if (isDark) Color.parseColor("#0F141C") else Color.parseColor("#FFFFFF")
            window.decorView.setBackgroundColor(bgColor)
            @Suppress("DEPRECATION")
            window.statusBarColor = Color.TRANSPARENT
            @Suppress("DEPRECATION")
            window.navigationBarColor = Color.TRANSPARENT
            val controller = WindowInsetsControllerCompat(window, window.decorView)
            controller.isAppearanceLightStatusBars = !isDark
            controller.isAppearanceLightNavigationBars = !isDark
        }
    }
}
