package com.drivelog.app

import android.Manifest
import android.bluetooth.BluetoothAdapter
import android.bluetooth.BluetoothDevice
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import android.util.Log
import androidx.core.content.ContextCompat

/**
 * Native BroadcastReceiver registered in AndroidManifest.xml.
 * Directly receives Bluetooth ACL_CONNECTED / ACL_DISCONNECTED system broadcasts
 * even when the app has been swiped away from recents or the screen is off.
 */
class BluetoothDriveReceiver : BroadcastReceiver() {
    companion object {
        private const val TAG = "BluetoothDriveReceiver"
    }

    override fun onReceive(context: Context, intent: Intent?) {
        val action = intent?.action ?: return

        if (action == BluetoothAdapter.ACTION_STATE_CHANGED) {
            val state = intent.getIntExtra(BluetoothAdapter.EXTRA_STATE, BluetoothAdapter.ERROR)
            if ((state == BluetoothAdapter.STATE_TURNING_OFF || state == BluetoothAdapter.STATE_OFF) &&
                DrivePrefs.isTrackingActive(context)
            ) {
                Log.i(TAG, "Bluetooth turned off during drive -> stopping tracking service.")
                val stopIntent = Intent(context, DriveTrackingService::class.java).apply {
                    this.action = DriveTrackingService.ACTION_STOP_AND_SAVE
                }
                context.startService(stopIntent)
            }
            return
        }

        if (!DrivePrefs.isAutoTrackingEnabled(context)) return
        val targetAddress = DrivePrefs.getTargetBtAddress(context)
        if (targetAddress.isBlank()) return

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            val hasBtConnect = ContextCompat.checkSelfPermission(
                context,
                Manifest.permission.BLUETOOTH_CONNECT
            ) == PackageManager.PERMISSION_GRANTED
            if (!hasBtConnect) {
                Log.w(TAG, "Missing BLUETOOTH_CONNECT permission; cannot inspect BT device.")
                return
            }
        }

        val device: BluetoothDevice? = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            intent.getParcelableExtra(BluetoothDevice.EXTRA_DEVICE, BluetoothDevice::class.java)
        } else {
            @Suppress("DEPRECATION")
            intent.getParcelableExtra(BluetoothDevice.EXTRA_DEVICE)
        }

        val deviceAddress = device?.address?.trim()?.uppercase() ?: return
        if (deviceAddress != targetAddress) return

        val deviceName = try {
            device.name ?: DrivePrefs.getTargetBtName(context).ifBlank { "내 차량" }
        } catch (_: SecurityException) {
            DrivePrefs.getTargetBtName(context).ifBlank { "내 차량" }
        }

        when (action) {
            BluetoothDevice.ACTION_ACL_CONNECTED -> {
                Log.i(TAG, "Target car Bluetooth CONNECTED ($deviceName / $deviceAddress) -> starting DriveTrackingService")
                val hasFineLocation = ContextCompat.checkSelfPermission(
                    context,
                    Manifest.permission.ACCESS_FINE_LOCATION
                ) == PackageManager.PERMISSION_GRANTED
                if (!hasFineLocation) {
                    Log.w(TAG, "Missing ACCESS_FINE_LOCATION; cannot start location foreground service.")
                    return
                }
                val startIntent = Intent(context, DriveTrackingService::class.java).apply {
                    this.action = DriveTrackingService.ACTION_START_AUTO
                    putExtra(DriveTrackingService.EXTRA_SOURCE, "bluetooth")
                    putExtra(DriveTrackingService.EXTRA_BT_NAME, deviceName)
                }
                try {
                    ContextCompat.startForegroundService(context, startIntent)
                } catch (e: Exception) {
                    Log.e(TAG, "Failed to start DriveTrackingService: ${e.message}")
                }
            }

            BluetoothDevice.ACTION_ACL_DISCONNECTED -> {
                Log.i(TAG, "Target car Bluetooth DISCONNECTED ($deviceName / $deviceAddress) -> stopping DriveTrackingService")
                if (DrivePrefs.isTrackingActive(context) || DriveTrackingService.isRunning) {
                    val stopIntent = Intent(context, DriveTrackingService::class.java).apply {
                        this.action = DriveTrackingService.ACTION_STOP_AND_SAVE
                    }
                    try {
                        context.startService(stopIntent)
                    } catch (e: Exception) {
                        Log.e(TAG, "Failed to stop DriveTrackingService: ${e.message}")
                    }
                }
            }
        }
    }
}
