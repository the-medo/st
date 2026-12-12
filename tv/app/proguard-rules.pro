# kotlinx.serialization: keep generated serializers for the Jellyfin response classes.
-keepattributes *Annotation*, InnerClasses
-dontnote kotlinx.serialization.**
-keepclassmembers @kotlinx.serialization.Serializable class com.themedo.st.tv.** {
    *** Companion;
    kotlinx.serialization.KSerializer serializer(...);
}
-keepclasseswithmembers class com.themedo.st.tv.** {
    kotlinx.serialization.KSerializer serializer(...);
}

# JSch picks its algorithms by class name at run time (Bridge.kt).
-keep class com.jcraft.jsch.** { *; }
# Optional JSch integrations this app does not use.
-dontwarn org.slf4j.**
-dontwarn org.apache.logging.log4j.**
-dontwarn com.sun.jna.**
-dontwarn org.newsclub.**
-dontwarn org.ietf.jgss.**
-dontwarn javax.security.auth.kerberos.**
-dontwarn com.jcraft.jsch.**
