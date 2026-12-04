#!/usr/bin/env python3
"""Test the pinned Apple WebSocket implementation without launching an app.

Compiles the generated production .mm, real WebSocket.h/RefCounted and bundled
SocketRocket. Only unrelated engine headers are replaced by standard containers,
assertions and an empty Data header. Loopback peers require no business service.
"""
import base64
import hashlib
import importlib.util
import json
from pathlib import Path
import re
import socket
import socketserver
import ssl
import struct
import subprocess
import sys
import tempfile
import threading
import unittest

ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location('ios_adapter', ROOT / 'scripts/prepare-ios-dynamic.py')
adapter = importlib.util.module_from_spec(spec); spec.loader.exec_module(adapter)
sys.path.insert(0, str(ROOT / 'scripts'))
from hjgame import native_contract
ENGINE = ROOT / 'work/tools/CocosCreator.app/Contents/Resources/resources/3d/engine/native'


class ContractTests(unittest.TestCase):
    def test_old_sdk_is_rejected_before_export(self):
        for platform in ('android', 'ios'):
            with self.assertRaisesRegex(ValueError, 'build and pin a new SDK'):
                native_contract.verify_websocket(lambda _: b'', platform, None)
            with self.assertRaisesRegex(ValueError, 'build and pin a new SDK'):
                native_contract.describe_websocket(lambda _: b'old engine', platform)

    def test_contract_is_bound_to_the_runtime_sources(self):
        for platform in ('android', 'ios'):
            read = lambda name: (ROOT / name).read_bytes()
            contract = native_contract.describe_websocket(read, platform)
            native_contract.verify_websocket(read, platform, contract)
            with self.assertRaisesRegex(ValueError, 'differs'):
                native_contract.verify_websocket(lambda name: read(name) + b'\n', platform, contract)

    def test_socket_and_audio_features_survive_disabled_creator_exports(self):
        for audio in ('set(USE_AUDIO OFF)\n', 'set(USE_AUDIO ON)\n', ''):
            with self.subTest(audio=audio):
                result = adapter.runtime_features('set(USE_SOCKET OFF)\n' + audio)
                self.assertNotIn('USE_SOCKET OFF', result)
                self.assertNotIn('USE_AUDIO OFF', result)
                self.assertIn('USE_SOCKET ON', result)
                self.assertIn('USE_AUDIO ON', result)

    def test_pinned_layout_and_dependency_changes_fail_closed(self):
        with self.assertRaisesRegex(ValueError, 'layout changed'):
            adapter.adapt_websocket('different source')
        if ENGINE.exists():
            with self.assertRaisesRegex(ValueError, 'input changed'):
                adapter.socket_rocket_prefix(ENGINE, {})


PROBE = r'''
#import <Foundation/Foundation.h>
#import "SocketRocket/NSURLRequest+SRWebSocket.h"
#include "network/WebSocket.h"
#include <cassert>
#include <functional>
#include <cstdio>
using WS = cc::network::WebSocket;
static bool waitFor(std::function<bool()> done, double seconds=6) {
    auto end=[NSDate dateWithTimeIntervalSinceNow:seconds];
    while(!done() && [end timeIntervalSinceNow]>0)
        [[NSRunLoop mainRunLoop] runMode:NSDefaultRunLoopMode beforeDate:[NSDate dateWithTimeIntervalSinceNow:.005]];
    return done();
}
struct Probe : WS::Delegate {
    int opens=0, errors=0, closes=0, messages=0, code=0;
    std::string message, reason;
    void onOpen(WS*) override { assert(NSThread.isMainThread); opens++; }
    void onMessage(WS*, const WS::Data& d) override { assert(NSThread.isMainThread); messages++; message.assign(d.bytes,d.len); }
    void onError(WS*, const WS::ErrorCode&) override { assert(NSThread.isMainThread); errors++; }
    void onClose(WS* ws, uint16_t c, const std::string& r, bool) override {
        assert(NSThread.isMainThread); closes++;code=c;reason=r;ws->release();
    }
};
static WS* connect(Probe& probe, const std::string& url) {
    auto* ws=new WS;ws->addRef();ws->addRef();assert(ws->init(probe,url));return ws;
}
int main(int argc, char** argv) { @autoreleasepool {
    assert(argc==4);
    auto* request=[NSMutableURLRequest requestWithURL:[NSURL URLWithString:@"wss://localhost"]];
    request.SR_SSLPinnedCertificates=@[];assert(request.SR_SSLPinnedCertificates!=nil);
    std::string origin=std::string("ws://127.0.0.1:")+argv[1];
    Probe echo;auto* a=connect(echo,origin+"/echo"); assert(waitFor([&]{return echo.opens==1;}));
    std::string text="中文游戏资源消息:"+std::string(20*1024,'x');a->send(text);
    assert(waitFor([&]{return echo.messages==1;}));assert(echo.message==text);
    a->closeAsync(3001,"host-exit");assert(waitFor([&]{return echo.closes==1;}));
    assert(echo.code==3001 && echo.reason=="host-exit");a->release();
    Probe remote;auto* b=connect(remote,origin+"/remote");assert(waitFor([&]{return remote.closes==1;}));
    assert(remote.code==4001 && remote.reason=="expired");b->release();
    for(auto url : {origin+"/redirect",std::string("ws://127.0.0.1:")+argv[3]+"/failed",
                    std::string("wss://127.0.0.1:")+argv[2]+"/untrusted"}) {
        Probe failure;auto* ws=connect(failure,url);assert(waitFor([&]{return failure.closes==1;}));
        assert(failure.opens==0 && failure.errors==1);ws->release();
    }
    Probe p,q,r;auto* c=connect(p,origin+"/echo");auto* d=connect(q,origin+"/echo");
    assert(waitFor([&]{return p.opens==1 && q.opens==1;}));
    c->closeAsync(3000,"resynchronize");
    auto* e=connect(r,origin+"/echo"); // Still CONNECTING during VM cleanup.
    c->release();d->release();e->release(); // Only delegate ownership remains, like JSB.
    WS::closeAllConnections();
    assert(p.closes==1 && q.closes==1 && r.closes==1);
    waitFor([]{return false;},.3);
    assert(p.closes==1 && q.closes==1 && r.closes==1 && r.opens==0);
    WS::closeAllConnections();
    puts("Apple Cocos WebSocket: echo, Unicode/20KiB, close codes/reasons, remote close, refusal, redirect rejection, untrusted TLS rejection, main-thread callbacks and VM cleanup passed");
} }
'''


def receive(sock, count):
    result = b''
    while len(result) < count:
        part = sock.recv(count - len(result))
        if not part: raise EOFError()
        result += part
    return result


def frame(op, payload):
    size = len(payload)
    header = bytes([0x80 | op])
    header += bytes([size]) if size < 126 else b'\x7e' + struct.pack('!H', size)
    return header + payload


class Peer(socketserver.BaseRequestHandler):
    def handle(self):
        try:
            sock = self.request; sock.settimeout(3)
            if self.server.tls: sock = self.server.tls.wrap_socket(sock, server_side=True)
            raw = b''
            while b'\r\n\r\n' not in raw: raw += receive(sock, 1)
            lines = raw.decode().split('\r\n'); route = lines[0].split()[1]
            self.server.routes.append(route)
            if route == '/redirect':
                sock.sendall(b'HTTP/1.1 302 Found\r\nLocation: /redirect-target\r\nContent-Length: 0\r\n\r\n'); return
            headers = dict(line.split(': ', 1) for line in lines[1:] if ': ' in line)
            key = next(v for k,v in headers.items() if k.lower() == 'sec-websocket-key')
            accept = base64.b64encode(hashlib.sha1((key + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').encode()).digest())
            sock.sendall(b'HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: '+accept+b'\r\n\r\n')
            if route == '/remote': sock.sendall(frame(8, struct.pack('!H',4001)+b'expired'))
            while True:
                one,two = receive(sock,2); length = two & 127
                if length == 126: length = struct.unpack('!H',receive(sock,2))[0]
                elif length == 127: length = struct.unpack('!Q',receive(sock,8))[0]
                mask = receive(sock,4) if two & 128 else None
                data = receive(sock,length)
                if mask: data = bytes(value ^ mask[i%4] for i,value in enumerate(data))
                if one & 15 == 8:
                    self.server.closes.append(data); sock.sendall(frame(8,data)); return
                sock.sendall(frame(one & 15,data))
        except (OSError, EOFError, ssl.SSLError): pass


class Server(socketserver.ThreadingTCPServer):
    daemon_threads = True
    allow_reuse_address = True
    def __init__(self, tls=None):
        super().__init__(('127.0.0.1',0), Peer); self.tls=tls;self.routes=[];self.closes=[]


@unittest.skipUnless(sys.platform == 'darwin' and ENGINE.exists(), 'Requires pinned Creator and macOS compiler')
class NativeTests(unittest.TestCase):
    def test_compiled_production_transport(self):
        locks = json.loads((ROOT / 'ios/sdk/Dynamic/engine-inputs.json').read_text())
        prefix, _ = adapter.socket_rocket_prefix(ENGINE, locks)
        with tempfile.TemporaryDirectory(prefix='hjgame-websocket-') as tmp:
            base=Path(tmp); includes=base/'include'
            for name, text in {
                'base/Macros.h':'#pragma once\n#include <cassert>\n#define CC_DLL\n#define CC_ASSERT_GT(a,b) assert((a)>(b))\n',
                'base/Data.h':'#pragma once\n',
                'platform/StdC.h':'#pragma once\n#include <cstdint>\n#include <cstring>\n',
                'base/std/container/vector.h':'#pragma once\n#include <vector>\nnamespace ccstd { using std::vector; }\n',
                'base/std/container/string.h':'#pragma once\n#include <string>\nnamespace ccstd { using std::string; }\n',
            }.items():
                p=includes/name;p.parent.mkdir(parents=True,exist_ok=True);p.write_text(text)
            (base/'Prefix.h').write_text(prefix)
            source=ENGINE/'cocos/network/WebSocket-apple.mm'
            self.assertEqual(hashlib.sha256(source.read_bytes()).hexdigest(),locks['cocos/network/WebSocket-apple.mm'])
            (base/'WebSocket-apple.mm').write_text(adapter.adapt_websocket(source.read_text()))
            (base/'probe.mm').write_text(PROBE)
            rocket=ENGINE/'external/sources/SocketRocket'
            flags=['-std=c++17','-fobjc-arc','-I'+str(includes),'-I'+str(ENGINE/'cocos'),'-I'+str(rocket.parent),
                   '-include',str(base/'Prefix.h')]
            # Real Apple backend and headers must compile for both supported SDKs.
            for sdk,triple in [('iphoneos','arm64-apple-ios15.0'),('iphonesimulator','arm64-apple-ios15.0-simulator')]:
                sysroot=subprocess.check_output(['xcrun','--sdk',sdk,'--show-sdk-path'],text=True).strip()
                subprocess.run(['xcrun','clang++',*flags,'-target',triple,'-isysroot',sysroot,'-fsyntax-only',str(base/'WebSocket-apple.mm')],check=True)
            # Build SocketRocket as ObjC, not ObjC++ (its C symbols must keep C linkage).
            objects=[]
            rocket_includes=['-I'+str(rocket),'-I'+str(rocket.parent), *['-I'+str(p) for p in sorted((rocket/'Internal').rglob('*')) if p.is_dir()], '-I'+str(rocket/'Internal')]
            for i,source in enumerate(sorted(rocket.rglob('*.m'))):
                obj=base/f'rocket-{i}.o';objects.append(str(obj))
                subprocess.run(['xcrun','clang','-fobjc-arc','-w',*rocket_includes,'-include',str(base/'Prefix.h'),'-c',str(source),'-o',str(obj)],check=True)
            binary=base/'probe'
            subprocess.run(['xcrun','clang++',*flags,'-framework','Foundation','-framework','Security','-framework','CFNetwork',
                            str(base/'WebSocket-apple.mm'),str(ENGINE/'cocos/base/RefCounted.cpp'),str(base/'probe.mm'),*objects,'-o',str(binary)],check=True)
            symbols=subprocess.check_output(['nm','-gjU',str(binary)],text=True)
            self.assertNotRegex(symbols,r'(?m)^_(?:SR|import_NS(?:RunLoop|URLRequest)_SR|OBJC_CLASS_\$_(?:SR|WebSocketImpl))')
            subprocess.run(['openssl','req','-x509','-newkey','rsa:2048','-nodes','-keyout',str(base/'key.pem'),'-out',str(base/'cert.pem'),
                            '-days','1','-subj','/CN=localhost'],check=True,capture_output=True)
            tls=ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER);tls.load_cert_chain(base/'cert.pem',base/'key.pem')
            servers=[Server(),Server(tls)]
            with socket.socket() as unused:
                unused.bind(('127.0.0.1',0));dead_port=unused.getsockname()[1]
            try:
                for server in servers: threading.Thread(target=server.serve_forever,daemon=True).start()
                subprocess.run([str(binary),str(servers[0].server_address[1]),str(servers[1].server_address[1]),str(dead_port)],check=True,timeout=40)
                self.assertIn(struct.pack('!H',3001)+b'host-exit', servers[0].closes)
                self.assertNotIn('/redirect-target',servers[0].routes)
                self.assertEqual(servers[1].routes,[], 'Untrusted TLS must fail before HTTP/authentication')
            finally:
                for server in servers: server.shutdown();server.server_close()


if __name__ == '__main__': unittest.main()
