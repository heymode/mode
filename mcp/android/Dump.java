package app.heymode.mcp;

import android.app.UiAutomation;
import android.view.accessibility.AccessibilityNodeInfo;

import java.io.File;
import java.lang.reflect.Method;
import java.util.concurrent.TimeoutException;

/**
 * Dumps the screen's UI tree as uiautomator's XML, without its long wait. Run as the shell user:
 *
 *     ANDROID_DATA=/data/local/tmp CLASSPATH=/system/framework/uiautomator.jar:/data/local/tmp/mode-mcp-helper.dex \
 *         app_process / app.heymode.mcp.Dump <out.xml> [idle ms] [timeout ms]
 *
 * `uiautomator dump` waits for the screen to be idle for a full second, within ten, and gives up
 * with "could not get idle state" on any screen that keeps changing: a ticking clock, a spinner,
 * a video. This does what its DumpCommand does, with the phone's own uiautomator classes (so the
 * XML is the same), but waits for a short idle (300 ms by default, at most 2.5 s) and then dumps
 * whatever is there. Prints "ok idle" or "ok busy" (it never settled), or "error <what>".
 */
public final class Dump {
    private Dump() {}

    public static void main(String[] args) {
        Object wrapper = null;
        try {
            if (args.length < 1) throw new IllegalArgumentException("usage: Dump <out.xml> [idle ms] [timeout ms]");
            File out = new File(args[0]);
            long idleMs = args.length > 1 ? Long.parseLong(args[1]) : 300;
            long timeoutMs = args.length > 2 ? Long.parseLong(args[2]) : 2500;

            Class<?> wrapperClass = Class.forName("com.android.uiautomator.core.UiAutomationShellWrapper");
            wrapper = wrapperClass.getConstructor().newInstance();
            wrapperClass.getMethod("connect").invoke(wrapper);
            wrapperClass.getMethod("setCompressedLayoutHierarchy", boolean.class).invoke(wrapper, false);
            UiAutomation automation = (UiAutomation) wrapperClass.getMethod("getUiAutomation").invoke(wrapper);

            boolean idle = true;
            try {
                automation.waitForIdle(idleMs, timeoutMs);
            } catch (TimeoutException e) {
                idle = false;
            }

            AccessibilityNodeInfo root = null;
            for (int i = 0; i < 10 && root == null; i++) {
                root = automation.getRootInActiveWindow();
                if (root == null) Thread.sleep(100);
            }
            if (root == null) throw new IllegalStateException("no active window");

            int rotation = 0;
            int width = 0;
            int height = 0;
            try {
                // DisplayManagerGlobal.getInstance().getRealDisplay(0): rotation and size, as DumpCommand reads them.
                Class<?> dmg = Class.forName("android.hardware.display.DisplayManagerGlobal");
                Object global = dmg.getMethod("getInstance").invoke(null);
                Object display = dmg.getMethod("getRealDisplay", int.class).invoke(global, 0);
                rotation = (Integer) display.getClass().getMethod("getRotation").invoke(display);
                android.graphics.Point size = new android.graphics.Point();
                display.getClass().getMethod("getRealSize", android.graphics.Point.class).invoke(display, size);
                width = size.x;
                height = size.y;
            } catch (Throwable ignored) {
                // The XML still has every node's bounds; the server works out the size from them.
            }

            Class<?> dumper = Class.forName("com.android.uiautomator.core.AccessibilityNodeInfoDumper");
            Method dump = dumper.getMethod("dumpWindowToFile", AccessibilityNodeInfo.class, File.class, int.class, int.class, int.class);
            dump.invoke(null, root, out, rotation, width, height);
            System.out.println(idle ? "ok idle" : "ok busy");
        } catch (Throwable t) {
            Throwable cause = t.getCause() != null ? t.getCause() : t;
            System.out.println("error " + cause);
            System.exit(1);
        } finally {
            if (wrapper != null) {
                try {
                    wrapper.getClass().getMethod("disconnect").invoke(wrapper);
                } catch (Throwable ignored) {
                    // Exiting releases it anyway.
                }
            }
        }
        System.exit(0);
    }
}
