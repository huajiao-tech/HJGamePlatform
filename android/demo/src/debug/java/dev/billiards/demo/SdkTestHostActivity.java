package dev.billiards.demo;

/** Debug-only plain host used to test SDK cleanup when the host does not forward destroy. */
public final class SdkTestHostActivity extends android.app.Activity {
    public final java.util.concurrent.CountDownLatch destroyed = new java.util.concurrent.CountDownLatch(1);
    @Override protected void onDestroy() { super.onDestroy(); destroyed.countDown(); }
}
