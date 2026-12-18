# Keep Capacitor plugin methods
-keep class com.drivelog.app.DriveLogPlugin { *; }
-keepclassmembers class com.drivelog.app.DriveLogPlugin {
    @com.getcapacitor.PluginMethod <methods>;
}
