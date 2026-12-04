package dev.billiards.sdk;

/** M0 diagnostics of the real shared C++ core; no shot physics or renderer. */
public final class CoreDiagnostics {
    static { System.loadLibrary("billiards_jni"); }
    private CoreDiagnostics() {}
    public static native String version();
    /** Triples of ball id, x metres, y metres. */
    public static native double[] initialLayout();
    /** Cue contact centre x/y, distance metres, object id (-1 = straight cushion). */
    public static native double[] aimInitialRack(double directionX, double directionY);
}
