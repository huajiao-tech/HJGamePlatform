#!/usr/bin/env python3
"""Exercise the generated Cocos Android client policy with its isolated OkHttp JARs."""
import hashlib
import http.server
import json
import os
from pathlib import Path
import re
import subprocess
import tempfile
import threading
import unittest

ROOT=Path(__file__).resolve().parents[1]
JARS=ROOT/'android/cocos-core/build/generated/isolated-engine-jars'

class RedirectTests(unittest.TestCase):
    @unittest.skipUnless((JARS/'okhttp-3.12.14.jar').exists(), 'Build Core Java dependencies first')
    def test_generated_client_rejects_redirect_before_authentication(self):
        lock=json.loads((ROOT/'toolchain.lock.json').read_text())
        original=ROOT/'work/tools/CocosCreator.app/Contents/Resources/resources/3d/engine/native/cocos/platform/android/java/src/com/cocos/lib/websocket/CocosWebSocket.java'
        self.assertEqual(hashlib.sha256(original.read_bytes()).hexdigest(),lock['androidEmbeddedAdapter']['javaSourceSha256']['websocket/CocosWebSocket.java'])
        subprocess.run(['python3',str(ROOT/'scripts/prepare-embedded-adapter.py')],check=True,capture_output=True)
        generated=ROOT/'build/embedded-adapter/java/com/cocos/lib/websocket/CocosWebSocket.java'
        source=generated.read_text()
        expression=re.search(r'OkHttpClient.Builder builder\s*=\s*(.*?);',source,re.S).group(1)
        package=lock['androidEmbeddedAdapter']['dependencyIsolation']['packages']['org/cocos2dx/okhttp3'].replace('/','.')
        program='''import PACKAGE.*;
import java.util.Collections;
import java.util.concurrent.*;
public class PolicyProbe {
 public static void main(String[] args) throws Exception {
  Dispatcher dispatcher=new Dispatcher();int _timeout=1000;
  OkHttpClient client=(EXPRESSION).build();
  if(client.followRedirects() || client.followSslRedirects() || client.retryOnConnectionFailure()) throw new AssertionError("unsafe transport policy");
  CountDownLatch done=new CountDownLatch(1);int[] result={0};
  WebSocket ws=client.newWebSocket(new Request.Builder().url(args[0]).build(),new WebSocketListener(){
   public void onOpen(WebSocket ws, Response response) {result[0]=-1;ws.cancel();done.countDown();}
   public void onFailure(WebSocket ws, Throwable error, Response response){result[0]=response==null?-2:response.code();done.countDown();}
  });
  boolean finished=done.await(6,TimeUnit.SECONDS);ws.cancel();client.dispatcher().executorService().shutdownNow();client.connectionPool().evictAll();
  if(!finished || result[0]!=302) throw new AssertionError("redirect was not rejected: "+result[0]);
  System.out.println("Generated Android Cocos client: redirect rejected before open/auth; JS owns retries");
 }
}
'''.replace('PACKAGE',package).replace('EXPRESSION',expression)
        routes=[]
        class Handler(http.server.BaseHTTPRequestHandler):
            def do_GET(self):
                routes.append(self.path);self.send_response(302);self.send_header('Location','/redirect-target');self.send_header('Content-Length','0');self.end_headers()
            def log_message(self,*args):pass
        server=http.server.ThreadingHTTPServer(('127.0.0.1',0),Handler)
        try:
            threading.Thread(target=server.serve_forever,daemon=True).start()
            with tempfile.TemporaryDirectory(prefix='hjgame-android-websocket-') as tmp:
                base=Path(tmp);(base/'PolicyProbe.java').write_text(program)
                cp=os.pathsep.join(str(JARS/name) for name in ('okhttp-3.12.14.jar','okio-1.15.0.jar'))
                subprocess.run(['javac','-cp',cp,str(base/'PolicyProbe.java')],check=True)
                subprocess.run(['java','-cp',str(base)+os.pathsep+cp,'PolicyProbe',f'ws://127.0.0.1:{server.server_address[1]}/redirect'],check=True,timeout=12)
            self.assertEqual(routes,['/redirect'],'Never follow a room-scoped connection to another destination')
        finally:server.shutdown();server.server_close()

if __name__=='__main__':unittest.main()
