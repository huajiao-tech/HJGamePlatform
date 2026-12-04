package dev.billiards.sdk;

public final class SdkException extends IllegalStateException {
    public enum Code { NOT_INITIALIZED, ALREADY_INITIALIZED, SESSION_BUSY, WRONG_THREAD,
        DESTROYED, ENGINE_UNAVAILABLE, FEATURE_UNAVAILABLE }
    public final Code code;
    public SdkException(Code code, String message) { super(message); this.code = code; }
}
