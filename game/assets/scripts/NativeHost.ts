import { native, sys } from 'cc';
import { hasDynamicGameHost, callDynamicHost } from './DynamicGameHost';

type IOSHost = typeof globalThis & {
    billiardsHost?: (method: string, ...args: (string | number)[]) => number | boolean | void;
};

/** Android retains its JNI contract; embedded native hosts provide a JSB function. */
export function callNativeHost(method: string, androidSignature: string, ...args: (string | number)[]): any {
    if (!sys.isNative) return;
    if (hasDynamicGameHost()) return callDynamicHost(method, androidSignature, ...args);
    if (sys.os === 'Android') {
        return native.reflection.callStaticMethod('dev/billiards/runtime/NativeRuntime', method, androidSignature, ...args);
    }
    const host = (globalThis as IOSHost).billiardsHost;
    if (host) return host(method, ...args);
    throw new Error('Native host bridge is unavailable');
}
