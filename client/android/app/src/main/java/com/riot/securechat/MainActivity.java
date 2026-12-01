package com.riot.securechat;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.media.AudioAttributes;
import android.media.RingtoneManager;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        createNotificationChannels();
    }

    private void createNotificationChannels() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            NotificationManager manager = getSystemService(NotificationManager.class);
            if (manager == null) return;

            // High-priority Messages channel (heads-up banner + sound + vibration even when app is closed)
            Uri notifSound = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_NOTIFICATION);
            AudioAttributes notifAudio = new AudioAttributes.Builder()
                    .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                    .setUsage(AudioAttributes.USAGE_NOTIFICATION)
                    .build();
            NotificationChannel msgChannel = new NotificationChannel(
                    "riot_messages",
                    "Messages",
                    NotificationManager.IMPORTANCE_HIGH
            );
            msgChannel.setDescription("Incoming encrypted chat messages");
            msgChannel.enableVibration(true);
            msgChannel.setVibrationPattern(new long[]{0, 200, 100, 200});
            msgChannel.setSound(notifSound, notifAudio);
            msgChannel.setLockscreenVisibility(Notification.VISIBILITY_PUBLIC);
            manager.createNotificationChannel(msgChannel);

            // High-priority Calls channel (ringtone + long vibration)
            Uri ringSound = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_RINGTONE);
            AudioAttributes ringAudio = new AudioAttributes.Builder()
                    .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                    .setUsage(AudioAttributes.USAGE_NOTIFICATION_RINGTONE)
                    .build();
            NotificationChannel callChannel = new NotificationChannel(
                    "riot_calls",
                    "Incoming Calls",
                    NotificationManager.IMPORTANCE_HIGH
            );
            callChannel.setDescription("Incoming voice and video calls");
            callChannel.enableVibration(true);
            callChannel.setVibrationPattern(new long[]{0, 500, 250, 500, 250, 500});
            callChannel.setSound(ringSound, ringAudio);
            callChannel.setLockscreenVisibility(Notification.VISIBILITY_PUBLIC);
            manager.createNotificationChannel(callChannel);
        }
    }
}
