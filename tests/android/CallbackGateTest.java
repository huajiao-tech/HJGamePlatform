import dev.billiards.sdk.internal.CallbackGate;
import java.util.ArrayList;
import java.util.List;

public final class CallbackGateTest {
    public static void main(String[] args) {
        List<Runnable> queue = new ArrayList<>();
        int[] calls = {0};
        for (int i = 0; i < 100; ++i) {
            CallbackGate<int[]> old = new CallbackGate<>(calls, queue::add);
            old.post(listener -> listener[0]++);
            old.close(); old.close();
        }
        CallbackGate<int[]> current = new CallbackGate<>(calls, queue::add);
        current.post(listener -> listener[0] += 2);
        if (calls[0] != 0) throw new AssertionError("callback must be dispatched");
        for (Runnable job : queue) job.run();
        if (calls[0] != 2) throw new AssertionError("destroyed listener received callback");
        current.close();
        System.out.println("PASS: callback suppression after 100 close cycles (JVM only, not Android/Cocos lifecycle)");
    }
}
