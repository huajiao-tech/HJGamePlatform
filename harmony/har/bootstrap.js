(function (host) {
  // Only generic lifecycle messages cross this bridge. Sockets/audio use Cocos APIs.
  host.hjGameDispatch = function (request, json) {
    let accepted = false;
    try {
      if (typeof host.hjGameHostJson === 'function') {
        host.hjGameHostJson(json); accepted = true;
      }
    } catch (_) { /* Runtime sends a sanitized failure event. */ }
    host.hjGameNativeHost('dispatchAck', JSON.stringify({ request, accepted }));
  };
})(globalThis);
