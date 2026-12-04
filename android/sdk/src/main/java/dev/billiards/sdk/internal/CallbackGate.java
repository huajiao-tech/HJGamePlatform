package dev.billiards.sdk.internal;

import java.util.function.Consumer;

/** Owner-thread confinement. Queued jobs must not retain the listener after close. */
public final class CallbackGate<T> {
    private T listener;
    private final Consumer<Runnable> dispatch;
    public CallbackGate(T listener, Consumer<Runnable> dispatch) {
        this.listener = listener;
        this.dispatch = dispatch;
    }
    public void post(Consumer<T> event) {
        dispatch.accept(() -> {
            T target = listener;
            if (target != null) event.accept(target);
        });
    }
    public void close() { listener = null; }
}
