package dev.billiards.runtime;

import android.content.res.AssetManager;
import android.media.AudioAttributes;
import android.media.SoundPool;
import android.os.Handler;
import android.os.Looper;
import android.util.Log;
import java.io.IOException;

/** Main-thread, bounded short effects. Host owns audio focus and routing. */
final class RuntimeSound {
    private final Handler main=new Handler(Looper.getMainLooper());
    private SoundPool pool;
    private final int[] sounds=new int[4],streams=new int[8];
    private final boolean[] loaded=new boolean[4];
    private int next,plays;
    private volatile int status; // 0 loading, 1 ready, -1 unavailable, -2 released
    RuntimeSound(AssetManager assets){
        try{
            pool=new SoundPool.Builder().setMaxStreams(8).setAudioAttributes(new AudioAttributes.Builder()
                .setUsage(AudioAttributes.USAGE_GAME).setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION).build()).build();
            pool.setOnLoadCompleteListener((owner,id,result)->main.post(()->{
                if(pool!=owner||status<0)return;
                if(result!=0){status=-1;stop();return;}
                int count=0;for(int i=0;i<4;i++){if(sounds[i]==id)loaded[i]=true;if(loaded[i])count++;}
                if(count==4)status=1;
            }));
            String[] names={"cue","ball","rail","pocket"};
            for(int i=0;i<4;i++)try(var descriptor=assets.openFd("billiards-sdk/sound/"+names[i]+".wav")){
                sounds[i]=pool.load(descriptor,1);if(sounds[i]==0)throw new IOException("SoundPool load refused");
            }
            main.postDelayed(()->{if(status==0){status=-1;stop();Log.w("BilliardsSound","Effects load timed out");}},10000);
        }catch(IOException|RuntimeException e){status=-1;if(pool!=null){pool.release();pool=null;}Log.w("BilliardsSound","Effects unavailable",e);}
    }
    int status(){return status;}
    void play(int kind,float volume){
        if(status!=1||pool==null||kind<1||kind>4||!Float.isFinite(volume)||volume<=0)return;
        int slot=next;next=(next+1)%streams.length;if(streams[slot]!=0)pool.stop(streams[slot]);
        float gain=Math.min(.14f,volume);
        streams[slot]=pool.play(sounds[kind-1],gain,gain,1,0,1);
        if(streams[slot]!=0)plays++;
        // SoundPool has no completion callback; retire the bookkeeping after the longest clip.
        int id=streams[slot];main.postDelayed(()->{if(streams[slot]==id)streams[slot]=0;},300);
    }
    void stop(){if(pool!=null)for(int i=0;i<streams.length;i++){if(streams[i]!=0)pool.stop(streams[i]);streams[i]=0;}}
    void release(){main.removeCallbacksAndMessages(null);stop();status=-2;if(pool!=null){pool.setOnLoadCompleteListener(null);pool.release();pool=null;}}
    int[] diagnostics(){int count=0;for(int s:streams)if(s!=0)count++;return new int[]{status,plays,count};}
}
