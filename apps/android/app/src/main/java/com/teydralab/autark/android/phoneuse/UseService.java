// Owns: phone use (B-078, D6) – an AccessibilityService that reads nothing until a request asks (its config listens to
// window changes only, and this class ignores them), then does one step: ui_tree (the active window's tree,
// ScreenTree), screenshot (Android 11+), tap (ACTION_CLICK on the element there, else – and always inside a WebView – a short press), swipe (a curved,
// jittered finger path, Gestures), type (ACTION_SET_TEXT on the focused field, Enter between lines; answers what the
// field reads afterwards, TypedText.readback), key (back, home,
// recents, notifications, quick_settings, enter), open (an app or a link) and say (16.11.2026: the AI's short line in the
// bubble, or with ask its question with ✓ and ✕ – {answer: yes|no|none}, none after ASK_MS; a ✓ makes the job active;
// KI-Runde 17.11.2026: the question also vibrates once and, with the screen off or the app not in front, is a
// notification whose ✓ / ✕ answer it the same way – AskNotice, answerAsk) and done (owner 19.11.2026: the PC's run is
// over or idle – the bubble goes at once instead of lingering). Each step runs within its limit (StepDeadline, UseLink;
// 27.11.2026), and open waits until its app came to the front (awaitFront) instead of saying "opened" for an app that
// never showed.
// Each step shows the bubble (UseBubble, naming the request's agent `by`); the AI's screenshot leaves it out and its own
// gestures pass through it. Who has the phone is UseState (owner 10.11.2026 16:18, 15.11.2026): the person's touch pauses
// until 5 s after their last touch, their Pause until Continue, their ✕ ends the job for good. Turning "Use this phone"
// on once (UseDisclosure) covers every app – no question per app (owner 10.11.2026). The PC asks through UseLink.
// While the service is on it also carries the person's own to-do button over every app (TodoButton, shown while this
// phone is paired); both the AI's screenshot and the to-do button's take the screen without the bubble and the button
// (capture, one at a time).
// Never: acts while paused or ended, or reads a password's text.
package com.teydralab.autark.android.phoneuse;

import android.accessibilityservice.AccessibilityService;
import android.accessibilityservice.GestureDescription;
import android.content.Intent;
import android.graphics.Bitmap;
import android.graphics.Path;
import android.graphics.Rect;
import android.net.Uri;
import android.os.Build;
import android.os.SystemClock;
import android.os.Bundle;
import android.util.Base64;
import android.util.DisplayMetrics;
import android.view.Display;
import android.view.accessibility.AccessibilityEvent;
import android.view.accessibility.AccessibilityNodeInfo;
import java.io.ByteArrayOutputStream;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.Random;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicReference;
import java.util.function.Consumer;
import com.teydralab.autark.android.relay.Json;

public final class UseService extends AccessibilityService {
    /** A refused or failed step: `code` as phoneUse.reply's error code. */
    public static final class UseError extends Exception {
        public final String code;
        UseError(String code, String message) { super(message); this.code = code; }
    }

    private static final int SHOT_WIDTH = 720;
    /** How long the AI's question waits for the person's ✓ or ✕ (the PC waits a little longer). */
    static final long ASK_MS = 60_000;
    private static volatile UseService current;
    private static volatile Runnable changed;

    private final Random random = new Random();
    private final UseState state = new UseState();
    private final TypeTarget target = new TypeTarget();
    private UseBubble bubble;
    /** The running question's answer (phone.say ask), for a tap on its notification; null while none runs. */
    private volatile Consumer<String> asking;
    private TodoButton todo;
    private final Object shooting = new Object();

    /** The service while it is on (Accessibility settings), else null. */
    public static UseService current() { return current; }

    /** task_7h78g0xj – "Forget this phone" (MainActivity, main thread): the to-do bubble's draft was written for the company
     *  the phone forgets; it goes with it (the Forget dialog says so) instead of going out to the next company's PC. */
    public static void forgetDraft() {
        UseService service = current;
        TodoButton button = service == null ? null : service.todo;
        if (button != null) button.forgetDraft();
    }

    /** Called when the service turns on or off (UseLink tells the PC). */
    public static synchronized void onChange(Runnable listener) { changed = listener; }

    /** `listener` stops listening – only while it is still the one (an old company's link closing on its own thread
     *  never silences the next company's). */
    public static synchronized void dropChange(Runnable listener) { if (changed == listener) changed = null; }

    /** Tells the listener again (the person just agreed to the disclosure: UseLink reports "ready"). */
    public static void notifyChanged() {
        Runnable listener = changed;
        if (listener != null) listener.run();
    }

    /** Switches the service off (the person said "Not now" to the disclosure). */
    public static void turnOff() {
        UseService service = current;
        if (service != null) service.disableSelf();
    }

    @Override protected void onServiceConnected() {
        bubble = new UseBubble(this, new UseBubble.Person() {
            @Override public void pause() { if (state.pause()) show(); }
            @Override public void resume() { if (state.resume()) show(); }
            @Override public void end() { state.end(); bubble.close(); }
            @Override public void touched() { if (state.touched(System.currentTimeMillis())) show(); }
        });
        current = this;
        todo = new TodoButton(this);
        todo.start();
        // Turned on by hand in Android's settings without the in-app disclosure: show it now (on "Not now" it switches itself off).
        if (!UseConsent.agreed(this)) {
            try { startActivity(new Intent(this, UseDisclosure.class).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)); }
            catch (RuntimeException error) { EnablePrompt.show(this); }
        } else com.teydralab.autark.android.PhoneUseAsk.settle(this); // on and agreed: the standing request ("Let the AI use this phone") goes
        Runnable listener = changed;
        if (listener != null) listener.run();
    }

    @Override public boolean onUnbind(Intent intent) {
        current = null;
        if (bubble != null) bubble.close();
        if (todo != null) { todo.close(); todo = null; }
        Runnable listener = changed;
        if (listener != null) listener.run();
        return super.onUnbind(intent);
    }

    /** While phone.open waits for its app (and only then): the package of the last window that came up, not mine. */
    private volatile boolean watchingFront;
    private volatile String cameUp;

    @Override public void onAccessibilityEvent(AccessibilityEvent event) {
        // nothing is read until a request asks: only phone.open's own wait notes which app's window came up
        if (!watchingFront || event == null || event.getEventType() != AccessibilityEvent.TYPE_WINDOW_STATE_CHANGED) return;
        CharSequence pkg = event.getPackageName();
        if (pkg != null && !getPackageName().contentEquals(pkg)) cameUp = pkg.toString();
    }

    @Override public void onInterrupt() { /* Android's feedback interruption: no step of ours speaks */ }

    /** One step (off the main thread) of the PC's run `job` (null from an older PC) for the agent `by` (null: unnamed);
     *  the result as phoneUse.reply's `result`. */
    public Object run(String op, Map<String, Object> args, String job, String by) throws UseError {
        if ("done".equals(op)) { state.finished(job); bubble.finished(job); return Json.map(); } // no step: nothing is touched
        if (!UseConsent.agreed(this)) throw new UseError("off", "The person has not yet agreed to the phone-use disclosure in the app.");
        UseState.Refusal refused = state.step(job, System.currentTimeMillis());
        if ("say".equals(op)) return say(job, by, Json.str(args, "text"), Boolean.TRUE.equals(args.get("ask")), refused);
        if (refused != null) { show(); throw new UseError(refused.code, refused.message); }
        bubble.who(by, job);
        show();
        try {
            switch (op) {
                case "ui_tree": return tree(job);
                case "screenshot": return screenshot(job);
                case "tap": tap(job, num(args, "x"), num(args, "y")); return Json.map();
                case "swipe": swipe(num(args, "x1"), num(args, "y1"), num(args, "x2"), num(args, "y2"), (long) num(args, "durationMs")); return Json.map();
                case "type": { String now = type(job, Json.str(args, "text")); return now == null ? Json.map() : Json.map("text", now); }
                case "key": return Json.map("key", key(Json.str(args, "key")));
                case "open": return Json.map("opened", open(Json.str(args, "url"), Json.str(args, "package")));
                default: throw new UseError("bad_request", "Unknown step " + op + ".");
            }
        } finally {
            show();
        }
    }

    /** The bubble shows who has the phone now: active, paused by a touch (active again when its quiet wait is over),
     *  held by the person's Pause, or gone after ✕. */
    private void show() {
        switch (state.mode()) {
            case ACTIVE: bubble.active(); break;
            case PAUSED: if (state.byTouch()) bubble.touchPaused(state.quietIn(System.currentTimeMillis()), this::quiet); else bubble.held(); break;
            default: bubble.close();
        }
    }

    private void quiet() { if (state.quiet(System.currentTimeMillis()) || state.mode() == UseState.Mode.PAUSED) show(); }

    /** phone.say: the AI's line in the bubble, or with `ask` its question until ✓, ✕ or ASK_MS (the step thread waits). */
    private Map<String, Object> say(String job, String by, String text, boolean ask, UseState.Refusal refused) throws UseError {
        String line = text == null ? "" : text.replaceAll("\\s+", " ").trim();
        if (line.isEmpty()) throw new UseError("bad_request", "phone.say needs a text.");
        if (line.length() > 120) line = line.substring(0, 119) + "…";
        if (!ask && refused != null && "ended".equals(refused.code)) {
            throw new UseError("ended", "The person ended my phone use for this task with ✕, so the bubble stays closed for it; I tell them in the chat.");
        }
        bubble.who(by, job);
        if (!ask) { bubble.said(line); show(); return Json.map("ok", true); }
        AtomicReference<String> answer = new AtomicReference<>();
        CountDownLatch done = new CountDownLatch(1);
        Consumer<String> reply = (value) -> { if (answer.compareAndSet(null, value)) done.countDown(); };
        asking = reply;
        bubble.ask(line, reply);
        AskNotice.show(this, line);
        try { await(done, ASK_MS); }
        finally { asking = null; AskNotice.cancel(this); answer.compareAndSet(null, "none"); bubble.askDone("yes".equals(answer.get())); }
        if ("yes".equals(answer.get())) { state.agreed(job, System.currentTimeMillis()); show(); }
        return Json.map("answer", answer.get());
    }

    /** The person's ✓ ("yes") or ✕ ("no") on the question's notification (AskNotice), as if tapped in the bubble. */
    void answerAsk(String value) {
        Consumer<String> reply = asking;
        if (reply != null) reply.accept(value);
    }

    /** The person took the phone (or ended) while this step ran: it stops part-way. */
    private UseError interrupted() {
        UseState.Refusal why = state.midStep();
        return new UseError(why.code, why.message);
    }

    // ------------------------------------------------------------------ steps

    private Map<String, Object> tree(String job) throws UseError {
        AccessibilityNodeInfo root = root();
        look(job, root);
        int[] screen = screen();
        return Json.map("nodes", ScreenTree.flatten(new Wrapped(root)), "screen", Json.map("width", screen[0], "height", screen[1]));
    }

    private Map<String, Object> screenshot(String job) throws UseError {
        if (Build.VERSION.SDK_INT < 30) throw new UseError("unavailable", "Screenshots need Android 11 or newer; phone.ui_tree reads the screen.");
        look(job, root());
        Bitmap full;
        try { full = capture(); } catch (InterruptedException error) { Thread.currentThread().interrupt(); throw new UseError("conflict", "The step was interrupted on the phone."); }
        if (full == null) throw new UseError("unavailable", "Android did not hand over a screenshot right now (at most one per second).");
        int width = Math.min(SHOT_WIDTH, full.getWidth());
        int height = Math.round(full.getHeight() * (width / (float) full.getWidth()));
        Bitmap scaled = width == full.getWidth() ? full : Bitmap.createScaledBitmap(full, width, height, true);
        ByteArrayOutputStream jpeg = new ByteArrayOutputStream();
        scaled.compress(Bitmap.CompressFormat.JPEG, 70, jpeg);
        return Json.map("data", Base64.encodeToString(jpeg.toByteArray(), Base64.NO_WRAP), "mime", "image/jpeg", "width", width, "height", height,
                "screen", Json.map("width", full.getWidth(), "height", full.getHeight()));
    }

    /** The screen as the person's apps draw it – without the bubble and the to-do button (Android 11+; a thread of the
     *  caller's, never the main one). One at a time: Android hands out at most one screenshot per second. Null when
     *  Android handed none over. */
    Bitmap capture() throws InterruptedException {
        if (Build.VERSION.SDK_INT < 30) return null;
        synchronized (shooting) {
            AtomicReference<Bitmap> shot = new AtomicReference<>();
            CountDownLatch done = new CountDownLatch(1);
            TodoButton button = todo;
            bubble.hideForShot();
            if (button != null) button.hideForShot();
            try {
                takeScreenshot(Display.DEFAULT_DISPLAY, getMainExecutor(), new TakeScreenshotCallback() {
                    @Override public void onSuccess(ScreenshotResult result) {
                        Bitmap hardware = Bitmap.wrapHardwareBuffer(result.getHardwareBuffer(), result.getColorSpace());
                        if (hardware != null) shot.set(hardware.copy(Bitmap.Config.ARGB_8888, false));
                        result.getHardwareBuffer().close();
                        done.countDown();
                    }
                    @Override public void onFailure(int code) { done.countDown(); }
                });
                done.await(5_000, TimeUnit.MILLISECONDS);
            } finally {
                bubble.showAfterShot();
                if (button != null) button.showAfterShot();
            }
            return shot.get();
        }
    }

    private void tap(String job, float x, float y) throws UseError {
        AccessibilityNodeInfo root = root();
        List<ScreenTree.Node> visited = new ArrayList<>();
        List<Map<String, Object>> rows = ScreenTree.flatten(new Wrapped(root), visited);
        target.tapped(job, str(root.getPackageName()), fieldAt(visited, Math.round(x), Math.round(y)));
        int index = ScreenTree.clickableAt(rows, Math.round(x), Math.round(y));
        if (index >= 0 && !ScreenTree.insideWeb(rows, index) && ((Wrapped) visited.get(index)).info.performAction(AccessibilityNodeInfo.ACTION_CLICK)) return;
        int[] screen = screen();
        Gestures.Stroke press = Gestures.tap(x, y, screen[0], screen[1], random);
        gesture(press);
    }

    private void swipe(float x1, float y1, float x2, float y2, long durationMs) throws UseError {
        root();
        int[] screen = screen();
        gesture(Gestures.swipe(x1, y1, x2, y2, durationMs <= 0 ? 400 : durationMs, screen[0], screen[1], random));
    }

    /** Types `text`; what the field reads afterwards (TypedText.readback: null for a password field). */
    private String type(String job, String text) throws UseError {
        if (text == null) throw new UseError("bad_request", "No text.");
        AccessibilityNodeInfo root = root();
        String app = str(root.getPackageName());
        AccessibilityNodeInfo field = editable(root.findFocus(AccessibilityNodeInfo.FOCUS_INPUT));
        String refused = target.refuse(job, app, field == null ? null : TypeTarget.Field.of(identity(field), new Wrapped(field)));
        if (refused != null) throw new UseError("conflict", refused);
        String[] lines = text.split("\n", -1);
        for (int i = 0; i < lines.length; i++) {
            notLate();
            if (!state.acting()) throw interrupted();
            String moved = moved(app, field);
            if (moved != null) {
                throw new UseError("conflict", i == 0 ? moved + " Nothing was typed." : moved + " The first " + i + " line(s) went in, the rest did not.");
            }
            if (!lines[i].isEmpty()) {
                CharSequence before = existing(field);
                if (!setText(field, before + lines[i])) {
                    if (before.length() > 0) setText(field, before);
                    throw new UseError("conflict", "The field did not take the text.");
                }
            }
            if (i < lines.length - 1) enter(field);
        }
        field.refresh();
        return TypedText.readback(field.getText(), field.isPassword(), field.isShowingHintText());
    }

    // What the field really holds before the words go in. Some apps (WhatsApp) report an empty field's placeholder as
    // its text without isShowingHintText(); typing would then put "Message" in front. A known hint is compared; else the
    // field is cleared once: a placeholder shows the same words again, real text does not (it is put back in front of
    // the new words, as before). No cursor guess: on the Samsung (0.3.11, 10.11.2026) WhatsApp's search – a zero-width
    // space, then "Ask Meta AI or Search", no hint – still got the words behind its placeholder; the cursor check, which
    // kept any field whose cursor was not at 0, is the one path that leaves such a field untouched.
    private CharSequence existing(AccessibilityNodeInfo field) {
        CharSequence text = field.getText();
        if (field.isShowingHintText() || text == null || TypedText.placeholder(text, field.getHintText())) return "";
        if (!setText(field, "")) return text;
        CharSequence after = field.getText();
        if (field.isShowingHintText() || after == null || after.length() == 0 || !TypedText.same(after, text)) return text;
        return "";
    }

    private static boolean setText(AccessibilityNodeInfo field, CharSequence value) {
        Bundle args = new Bundle();
        args.putCharSequence(AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE, value);
        boolean ok = field.performAction(AccessibilityNodeInfo.ACTION_SET_TEXT, args);
        field.refresh();
        return ok;
    }

    private String key(String name) throws UseError {
        String key = name == null ? "" : name.trim().toLowerCase(java.util.Locale.ROOT);
        int action;
        switch (key) {
            case "back": action = GLOBAL_ACTION_BACK; break;
            case "home": action = GLOBAL_ACTION_HOME; break;
            case "recents": case "app_switch": action = GLOBAL_ACTION_RECENTS; break;
            case "notifications": action = GLOBAL_ACTION_NOTIFICATIONS; break;
            case "quick_settings": action = GLOBAL_ACTION_QUICK_SETTINGS; break;
            case "enter": {
                AccessibilityNodeInfo root = root();
                AccessibilityNodeInfo field = root.findFocus(AccessibilityNodeInfo.FOCUS_INPUT);
                if (field == null) throw new UseError("conflict", "No text field has the focus for Enter.");
                enter(field);
                return "enter";
            }
            default: throw new UseError("bad_request", "Through the Autark app the keys are back, home, recents, notifications, quick_settings and enter.");
        }
        if (!performGlobalAction(action)) throw new UseError("conflict", "Android did not press " + key + ".");
        return key;
    }

    private String open(String url, String pkg) throws UseError {
        Intent intent;
        if (pkg != null && !pkg.isEmpty()) {
            intent = getPackageManager().getLaunchIntentForPackage(pkg);
            if (intent == null) throw new UseError("not_found", pkg + " is not installed on this phone.");
        } else if (url != null && (url.startsWith("https://") || url.startsWith("http://"))) {
            intent = new Intent(Intent.ACTION_VIEW, Uri.parse(url));
        } else {
            throw new UseError("bad_request", "Give an http(s) link or a package name.");
        }
        intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        notLate();
        cameUp = null;
        watchingFront = pkg != null && !pkg.isEmpty();
        try {
            try { startActivity(intent); } catch (RuntimeException error) { throw new UseError("conflict", "Android did not open it: " + error.getMessage()); }
            if (watchingFront) awaitFront(pkg, null); // by package only here: no name under an icon to show
        } finally {
            watchingFront = false;
        }
        return pkg != null && !pkg.isEmpty() ? pkg : url;
    }

    /** How long phone.open waits for its app to come to the front (StepDeadline's 15 s hold this and one tree read). */
    static final long OPEN_WAIT_MS = 6_000;

    /**
     * 27.11.2026 (upstream 6a5c5cfc, SimplySign: "opened", yet the app never showed): the started app has to come to the
     * front – a window of its package came up, or the window in front is its own – else the step fails with which app is
     * there instead.
     */
    private void awaitFront(String pkg, String shown) throws UseError {
        long until = SystemClock.elapsedRealtime() + OPEN_WAIT_MS;
        for (int tick = 1; SystemClock.elapsedRealtime() < until; tick++) {
            if (pkg.equals(cameUp)) return;
            if (tick % 5 == 0) { // every half second: an app already in front brings no new window
                AccessibilityNodeInfo front = getRootInActiveWindow();
                if (front != null && pkg.contentEquals(front.getPackageName() == null ? "" : front.getPackageName())) return;
            }
            try { Thread.sleep(100); }
            catch (InterruptedException stop) { Thread.currentThread().interrupt(); throw new UseError("timeout", "The step ran out of time on the phone."); }
        }
        AccessibilityNodeInfo front = getRootInActiveWindow(); // an app already in front brings no new window: its own window counts
        String now = front == null ? null : str(front.getPackageName());
        if (pkg.equals(now) || pkg.equals(cameUp)) return;
        throw new UseError("conflict", AppNames.notInFront(shown, pkg, now != null && !now.isEmpty() ? now : cameUp, OPEN_WAIT_MS));
    }

    /** StepDeadline gave up on this step (its worker was interrupted): no tap, text or app start may follow late. */
    private static void notLate() throws UseError {
        if (Thread.currentThread().isInterrupted()) throw new UseError("timeout", "The step ran out of time on the phone; nothing more was done.");
    }

    // ------------------------------------------------------------------ helpers

    /** The active window. */
    /** Right before each change to the field (also before clearing a placeholder, and again after each Enter): still the
     *  same app in front and still the same field with the input focus? null if so, else what changed. No typing into a
     *  field that went to the background. */
    private String moved(String app, AccessibilityNodeInfo field) {
        AccessibilityNodeInfo front = getRootInActiveWindow();
        if (front == null || !app.equals(str(front.getPackageName()))) return "Another app came to the front.";
        AccessibilityNodeInfo focused = front.findFocus(AccessibilityNodeInfo.FOCUS_INPUT);
        if (focused == null || !focused.equals(field)) return "The input focus left the field.";
        return null;
    }

    /** phone.ui_tree / phone.screenshot: what the AI saw – the app in front and its focused text field. */
    private void look(String job, AccessibilityNodeInfo root) {
        AccessibilityNodeInfo focused = editable(root.findFocus(AccessibilityNodeInfo.FOCUS_INPUT));
        target.looked(job, str(root.getPackageName()), focused == null ? null : TypeTarget.Field.of(identity(focused), new Wrapped(focused)));
    }

    /** The smallest visible editable field under the point, or null. */
    private static TypeTarget.Field fieldAt(List<ScreenTree.Node> nodes, int x, int y) {
        TypeTarget.Field best = null;
        long bestArea = Long.MAX_VALUE;
        for (ScreenTree.Node node : nodes) {
            AccessibilityNodeInfo info = ((Wrapped) node).info;
            if (!info.isEditable() || !info.isVisibleToUser()) continue;
            int[] b = node.bounds();
            if (x < b[0] || x >= b[2] || y < b[1] || y >= b[3]) continue;
            long area = (long) (b[2] - b[0]) * (b[3] - b[1]);
            if (area < bestArea) { bestArea = area; best = TypeTarget.Field.of(identity(info), node); }
        }
        return best;
    }

    /** Android's identity of the view behind a node: the node snapshot itself, compared by AccessibilityNodeInfo.equals
     *  (full source node id + window id; stays while the keyboard moves the view, differs for a look-alike view). Never
     *  its hashCode alone: that folds the ids into 32 bits (AOSP AccessibilityNodeInfo, Konrad 12.11.2026 21:35). */
    private static Object identity(AccessibilityNodeInfo info) { return info; }

    private static AccessibilityNodeInfo editable(AccessibilityNodeInfo node) { return node != null && node.isEditable() ? node : null; }

    private static String str(CharSequence value) { return value == null ? "" : value.toString(); }

    private AccessibilityNodeInfo root() throws UseError {
        AccessibilityNodeInfo root = getRootInActiveWindow();
        if (root == null) throw new UseError("unavailable", "The screen has no readable window right now (locked, or a game drawing itself): phone.screenshot shows it.");
        return root;
    }

    private void enter(AccessibilityNodeInfo field) throws UseError {
        if (Build.VERSION.SDK_INT < 30 || !field.performAction(AccessibilityNodeInfo.AccessibilityAction.ACTION_IME_ENTER.getId())) {
            throw new UseError("conflict", "This field did not take Enter.");
        }
    }

    private void gesture(Gestures.Stroke stroke) throws UseError {
        notLate();
        if (!state.acting()) throw interrupted();
        Path path = new Path();
        path.moveTo(stroke.points[0], stroke.points[1]);
        for (int i = 2; i < stroke.points.length; i += 2) path.lineTo(stroke.points[i], stroke.points[i + 1]);
        GestureDescription description = new GestureDescription.Builder().addStroke(new GestureDescription.StrokeDescription(path, 0, stroke.durationMs)).build();
        CountDownLatch done = new CountDownLatch(1);
        AtomicBoolean ok = new AtomicBoolean(false);
        bubble.passThrough(true); // the AI's own finger lands on the app below, never on Pause or ✕
        try {
            state.ownGesture(System.currentTimeMillis(), stroke.durationMs);
            boolean sent = dispatchGesture(description, new GestureResultCallback() {
                @Override public void onCompleted(GestureDescription gesture) { ok.set(true); done.countDown(); }
                // Android cancels an injected gesture when a real finger comes down: the person took the phone.
                @Override public void onCancelled(GestureDescription gesture) { if (state.gestureCancelled(System.currentTimeMillis())) show(); done.countDown(); }
            }, null);
            if (!sent) throw new UseError("conflict", "Android did not take the gesture.");
            await(done, stroke.durationMs + 3_000);
        } finally {
            bubble.passThrough(false);
        }
        if (!ok.get()) throw state.acting() ? new UseError("conflict", "The gesture was interrupted.") : interrupted();
    }

    private int[] screen() {
        if (Build.VERSION.SDK_INT >= 30) {
            Rect bounds = ((android.view.WindowManager) getSystemService(WINDOW_SERVICE)).getCurrentWindowMetrics().getBounds();
            return new int[] { bounds.width(), bounds.height() };
        }
        DisplayMetrics metrics = getResources().getDisplayMetrics();
        return new int[] { metrics.widthPixels, metrics.heightPixels };
    }

    private static void await(CountDownLatch latch, long ms) throws UseError {
        try { latch.await(ms, TimeUnit.MILLISECONDS); }
        catch (InterruptedException error) { Thread.currentThread().interrupt(); throw new UseError("conflict", "The step was interrupted on the phone."); }
    }

    private static float num(Map<String, Object> args, String key) throws UseError {
        Object value = args.get(key);
        if (!(value instanceof Number)) throw new UseError("bad_request", key + " is missing.");
        return ((Number) value).floatValue();
    }

    /** An AccessibilityNodeInfo as ScreenTree reads it. */
    private static final class Wrapped implements ScreenTree.Node {
        final AccessibilityNodeInfo info;
        Wrapped(AccessibilityNodeInfo info) { this.info = info; }
        @Override public CharSequence text() { return info.getText(); }
        @Override public CharSequence desc() { return info.getContentDescription(); }
        @Override public String id() { return info.getViewIdResourceName(); }
        @Override public CharSequence cls() { return info.getClassName(); }
        @Override public CharSequence pkg() { return info.getPackageName(); }
        @Override public int[] bounds() { Rect r = new Rect(); info.getBoundsInScreen(r); return new int[] { r.left, r.top, r.right, r.bottom }; }
        @Override public boolean visible() { return info.isVisibleToUser(); }
        @Override public boolean clickable() { return info.isClickable(); }
        @Override public boolean scrollable() { return info.isScrollable(); }
        @Override public boolean checkable() { return info.isCheckable(); }
        @Override public boolean checked() { return info.isChecked(); }
        @Override public boolean enabled() { return info.isEnabled(); }
        @Override public boolean focused() { return info.isFocused(); }
        @Override public boolean selected() { return info.isSelected(); }
        @Override public boolean password() { return info.isPassword(); }
        @Override public int childCount() { return info.getChildCount(); }
        @Override public ScreenTree.Node child(int index) { AccessibilityNodeInfo child = info.getChild(index); return child == null ? null : new Wrapped(child); }
    }
}
