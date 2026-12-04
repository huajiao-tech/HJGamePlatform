package com.cocos.lib;
import android.app.Activity;
import android.content.ContextWrapper;
import java.io.File;
/** Tracked, idempotent platform setup; no audio focus or host window changes. */
public final class BilliardsPlatformServices {
    private static boolean global,helper,battery,canvas;
    public static void initialize(Activity host) {
        global=true;
        GlobalObject.init(new ContextWrapper(host.getApplicationContext()) {
            private File directory(File parent) {
                File dir=new File(parent,"billiards-sdk");
                if(!dir.isDirectory()&&!dir.mkdirs())throw new IllegalStateException("Cannot create SDK data directory");
                return dir;
            }
            @Override public File getFilesDir(){return directory(super.getFilesDir());}
            @Override public File getCacheDir(){return directory(super.getCacheDir());}
        },host);
        helper=true;CocosHelper.init();
        battery=true;CocosHelper.registerBatteryLevelReceiver(host.getApplicationContext());
        canvas=true;CanvasRenderingContext2DImpl.init(host.getApplicationContext());
    }
    public static void destroy() {
        RuntimeException failure=null;
        try{if(battery)CocosHelper.unregisterBatteryLevelReceiver(GlobalObject.getContext());}
        catch(IllegalArgumentException notRegistered){/* registerReceiver may have failed before registration. */}
        catch(RuntimeException e){failure=e;}
        finally{battery=false;}
        try{if(canvas)CanvasRenderingContext2DImpl.destroy();}
        catch(RuntimeException e){if(failure==null)failure=e;else failure.addSuppressed(e);}
        finally{canvas=false;}
        try{if(helper)CocosHelper.destroy();}
        catch(RuntimeException e){if(failure==null)failure=e;else failure.addSuppressed(e);}
        finally{helper=false;}
        try{if(global)GlobalObject.destroy();}
        catch(RuntimeException e){if(failure==null)failure=e;else failure.addSuppressed(e);}
        finally{global=false;}
        if(failure!=null)throw failure;
    }
}
