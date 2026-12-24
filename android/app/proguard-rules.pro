# Compose and AndroidX ship their own consumer rules; keep app entry points.
-keep class dev.raiden.client.RaidenApplication { *; }
-keep class dev.raiden.client.MainActivity { *; }

# WebView JS bridge interfaces are called reflectively from page scripts.
-keepclassmembers class * {
    @android.webkit.JavascriptInterface <methods>;
}

# Kotlin serialization / coroutines generic signatures.
-keepattributes Signature, InnerClasses, EnclosingMethod
-dontwarn org.jetbrains.annotations.**
