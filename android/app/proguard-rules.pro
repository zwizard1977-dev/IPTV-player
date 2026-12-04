-keep public class com.wizardiptv.firetv.MainActivity$WizardTvBridge
-keepclassmembers class com.wizardiptv.firetv.MainActivity$WizardTvBridge {
    @android.webkit.JavascriptInterface <methods>;
}
-keep class com.wizardiptv.firetv.NativeExoPlayerController { *; }
-keep class androidx.media3.** { *; }
-dontwarn androidx.media3.**
