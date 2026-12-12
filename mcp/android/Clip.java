package app.heymode.mcp;

import android.content.ClipData;
import android.os.IBinder;
import android.util.Base64;

import java.lang.reflect.Method;

/**
 * Puts text on the phone's clipboard, run as the shell user:
 *
 *     CLASSPATH=/data/local/tmp/mode-mcp-helper.dex app_process / app.heymode.mcp.Clip <base64 of UTF-8 text>
 *
 * The server then sends PASTE to the focused field. This is how Mode MCP types text
 * that `input text` can't (accents, Hindi, emoji): `input text` only knows the
 * keyboard's ASCII keys. The idea is the scrcpy server's (Apache-2.0, Genymobile):
 * the shell user may write the clipboard through the clipboard service as
 * `com.android.shell`.
 *
 * `setPrimaryClip` has gained arguments over the years (callingPackage, then userId,
 * then attributionTag, then deviceId), so the method is found by reflection and its
 * arguments are filled by type. Prints "ok", or "error <what>" and exits 1.
 *
 * Built by build-helper.sh into ../assets/mode-mcp-helper.dex.
 */
public final class Clip {
    private Clip() {}

    public static void main(String[] args) {
        try {
            if (args.length != 1) throw new IllegalArgumentException("usage: Clip <base64 text>");
            String text = new String(Base64.decode(args[0], Base64.DEFAULT), "UTF-8");
            IBinder binder = (IBinder) Class.forName("android.os.ServiceManager")
                    .getMethod("getService", String.class)
                    .invoke(null, "clipboard");
            if (binder == null) throw new IllegalStateException("no clipboard service");
            Object clipboard = Class.forName("android.content.IClipboard$Stub")
                    .getMethod("asInterface", IBinder.class)
                    .invoke(null, binder);
            ClipData clip = ClipData.newPlainText("Mode MCP", text);

            Method best = null;
            for (Method m : clipboard.getClass().getMethods()) {
                if (!m.getName().equals("setPrimaryClip") || !fillable(m)) continue;
                if (best == null || m.getParameterTypes().length > best.getParameterTypes().length) best = m;
            }
            if (best == null) throw new IllegalStateException("this Android has no setPrimaryClip we know");

            Class<?>[] types = best.getParameterTypes();
            Object[] values = new Object[types.length];
            int strings = 0;
            for (int i = 0; i < types.length; i++) {
                if (types[i] == ClipData.class) values[i] = clip;
                // The first String is the calling package; a later one is the attribution tag.
                else if (types[i] == String.class) values[i] = strings++ == 0 ? "com.android.shell" : null;
                // userId 0 (the phone's main user), then deviceId 0 (the default device).
                else values[i] = 0;
            }
            best.invoke(clipboard, values);
            System.out.println("ok");
        } catch (Throwable t) {
            Throwable cause = t.getCause() != null ? t.getCause() : t;
            System.out.println("error " + cause);
            System.exit(1);
        }
    }

    private static boolean fillable(Method m) {
        for (Class<?> type : m.getParameterTypes()) {
            if (type != ClipData.class && type != String.class && type != int.class) return false;
        }
        return true;
    }
}
