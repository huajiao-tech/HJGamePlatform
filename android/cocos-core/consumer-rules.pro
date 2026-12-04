# Published host API must remain callable from Java, Kotlin and existing binary hosts.
-keep public class dev.gameplatform.sdk.* { public protected *; }
-keep public interface dev.gameplatform.sdk.* { public *; }
-keep class dev.gameplatform.runtime.CocosRuntimeFactory { public <init>(); *; }
-keep class dev.gameplatform.runtime.CocosNative { *; }
-keep class com.cocos.lib.** { *; }
-keep class dev.billiards.internal.google.androidgamesdk.** { *; }
-keep class dev.billiards.internal.expansion.zipfile.** { *; }
