// Owns: host checks of the scanner's picture way (upstream 70f2c494, 26.11.2026, Stanislaus/Konrad): one "Choose QR image"
// button opens the system's own chooser (ACTION_GET_CONTENT, request 46) – no photo strip, no photo permission in any
// build. Reads the sources only. Never: a device test (the chooser and the camera are checked on a phone).
package com.teydralab.autark.android.pair;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.Paths;

public final class ChooseImageWiringTest {
    private static int assertions;

    private static void check(boolean ok, String what) {
        assertions++;
        if (!ok) throw new AssertionError(what);
    }

    private static String read(String root, String file) throws IOException {
        return new String(Files.readAllBytes(Paths.get(root, file)), StandardCharsets.UTF_8);
    }

    public static void main(String[] args) throws IOException {
        String root = System.getProperty("autark.android", ".");
        String pair = "app/src/main/java/com/teydralab/autark/android/pair/";
        check(!Files.exists(Paths.get(root, pair + "RecentStrip.java")), "the photo strip is gone");
        String choose = read(root, pair + "ChooseImage.java");
        check(choose.contains("\"Choose QR image\"") && choose.contains("ACTION_GET_CONTENT") && choose.contains("PICK_REQUEST = 46"), "one button opens the system chooser");
        check(!choose.contains("requestPermissions(") && !choose.contains("READ_MEDIA"), "the chooser asks for no permission");
        String screens = read(root, pair + "PairScreens.java");
        check(!screens.contains("RecentStrip") && screens.contains("new ChooseImage(activity, look, PairScreens::picked)") && screens.contains("code != ChooseImage.PICK_REQUEST"), "the scanner level uses it");
        for (String manifest : new String[] { "app/src/main/AndroidManifest.xml", "app/src/site/AndroidManifest.xml" }) {
            Path path = Paths.get(root, manifest);
            if (!Files.exists(path)) continue;
            String text = read(root, manifest);
            check(!text.contains("android.permission.READ_MEDIA_IMAGES") && !text.contains("READ_MEDIA_VISUAL_USER_SELECTED") && !text.contains("android.permission.READ_EXTERNAL_STORAGE"), "no photo permission in " + manifest);
        }
        System.out.println(assertions + " choose-QR-image wiring assertions passed.");
    }
}
