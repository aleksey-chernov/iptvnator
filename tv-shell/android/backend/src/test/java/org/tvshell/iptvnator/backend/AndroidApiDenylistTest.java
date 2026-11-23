package org.tvshell.iptvnator.backend;

import static org.tvshell.iptvnator.backend.TestMain.assertEquals;
import static org.tvshell.iptvnator.backend.TestMain.assertTrue;

import java.io.ByteArrayOutputStream;
import java.io.DataInputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.util.ArrayList;
import java.util.List;

/**
 * The backend compiles against JDK 11 but runs on Android API 25 without desugaring, where these
 * classes and members do not exist: the app would compile and crash on Fire OS 6 / Android 7.1.
 * Scans the constant pool of every compiled backend class for references to them.
 */
public class AndroidApiDenylistTest {

    /** Class-name prefixes missing on API 25. */
    static final String[] CLASSES = { "java/time/", "java/nio/file/", "java/util/Base64" };

    /** owner.name, or owner.name:descriptor when only one overload is new. */
    static final String[] MEMBERS = {
        "java/lang/String.join", "java/lang/String.isBlank", "java/lang/String.strip", "java/lang/String.stripLeading",
        "java/lang/String.stripTrailing", "java/lang/String.repeat", "java/lang/String.lines", "java/lang/String.indent",
        "java/lang/String.transform",
        "java/util/List.of", "java/util/List.copyOf", "java/util/Set.of", "java/util/Set.copyOf", "java/util/Map.of",
        "java/util/Map.copyOf", "java/util/Map.ofEntries", "java/util/Map.entry",
        "java/io/InputStream.readAllBytes", "java/io/InputStream.readNBytes", "java/io/InputStream.transferTo",
        "java/io/InputStream.nullInputStream", "java/io/InputStream.skipNBytes",
        "java/util/Objects.requireNonNullElse", "java/util/Objects.requireNonNullElseGet", "java/util/Objects.checkIndex",
        "java/util/Optional.isEmpty", "java/util/Optional.orElseThrow:()Ljava/lang/Object;",
        "java/util/stream/Collectors.toUnmodifiableList", "java/util/stream/Collectors.toUnmodifiableSet",
        "java/util/stream/Collectors.toUnmodifiableMap",
        "java/lang/Character.toString:(I)Ljava/lang/String;", "java/lang/Math.floorDiv:(JI)J", "java/lang/Math.floorMod:(JI)I",
        "java/lang/Math.multiplyExact:(JI)J", "java/lang/Integer.parseInt:(Ljava/lang/CharSequence;III)I",
        "java/lang/Long.parseLong:(Ljava/lang/CharSequence;III)J",
        "java/util/concurrent/CompletableFuture.orTimeout", "java/util/concurrent/CompletableFuture.completeOnTimeout",
    };

    /** Denylisted references in one class file. */
    static List<String> violations(byte[] classFile) throws IOException {
        DataInputStream in = new DataInputStream(new java.io.ByteArrayInputStream(classFile));
        if (in.readInt() != 0xCAFEBABE) throw new IOException("not a class file");
        in.readUnsignedShort();
        in.readUnsignedShort();
        int count = in.readUnsignedShort();
        String[] utf8 = new String[count];
        int[] classNames = new int[count];
        int[][] refs = new int[count][];
        int[][] nameAndTypes = new int[count][];
        for (int i = 1; i < count; i++) {
            int tag = in.readUnsignedByte();
            switch (tag) {
                case 1: utf8[i] = in.readUTF(); break;
                case 3: case 4: in.readInt(); break;
                case 5: case 6: in.readLong(); i++; break;
                case 7: classNames[i] = in.readUnsignedShort(); break;
                case 8: case 16: case 19: case 20: in.readUnsignedShort(); break;
                case 9: case 10: case 11: refs[i] = new int[] { tag, in.readUnsignedShort(), in.readUnsignedShort() }; break;
                case 12: nameAndTypes[i] = new int[] { in.readUnsignedShort(), in.readUnsignedShort() }; break;
                case 15: in.readUnsignedByte(); in.readUnsignedShort(); break;
                case 17: case 18: in.readUnsignedShort(); in.readUnsignedShort(); break;
                default: throw new IOException("unknown constant tag " + tag);
            }
        }
        List<String> found = new ArrayList<String>();
        for (int i = 1; i < count; i++) {
            if (classNames[i] != 0) {
                String name = utf8[classNames[i]];
                for (String prefix : CLASSES) if (name.startsWith(prefix) || name.startsWith("[L" + prefix)) found.add(name);
            }
            if (refs[i] != null && refs[i][0] != 9) {
                String owner = utf8[classNames[refs[i][1]]];
                int[] nat = nameAndTypes[refs[i][2]];
                String member = owner + "." + utf8[nat[0]];
                String withDescriptor = member + ":" + utf8[nat[1]];
                for (String denied : MEMBERS) if (denied.equals(member) || denied.equals(withDescriptor)) found.add(withDescriptor);
            }
        }
        return found;
    }

    private static byte[] read(File file) throws IOException {
        try (InputStream in = new FileInputStream(file)) {
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            byte[] buffer = new byte[8192];
            int n;
            while ((n = in.read(buffer)) != -1) out.write(buffer, 0, n);
            return out.toByteArray();
        }
    }

    private static void collect(File dir, List<File> out) {
        File[] children = dir.listFiles();
        if (children == null) return;
        for (File child : children) {
            if (child.isDirectory()) collect(child, out);
            else if (child.getName().endsWith(".class")) out.add(child);
        }
    }

    /** Compiled with this test, only to prove the scanner sees a denylisted call. */
    static final class UsesJoin {
        private UsesJoin() {
        }

        static String joined() {
            return String.join(",", "a", "b");
        }
    }

    public void testScannerFindsADenylistedCall() throws Exception {
        File self = new File(AndroidApiDenylistTest.class.getProtectionDomain().getCodeSource().getLocation().toURI());
        File compiled = new File(self, UsesJoin.class.getName().replace('.', File.separatorChar) + ".class");
        List<String> found = violations(read(compiled));
        assertEquals("String.join seen", Integer.valueOf(1), Integer.valueOf(found.size()));
        assertTrue("member", found.get(0).startsWith("java/lang/String.join:"));
    }

    public void testBackendClassesUseOnlyApi25Members() throws Exception {
        File main = new File(HttpFetcher.class.getProtectionDomain().getCodeSource().getLocation().toURI());
        List<File> classes = new ArrayList<File>();
        collect(main, classes);
        assertTrue("backend classes found: " + classes.size(), classes.size() > 30);
        boolean epgScanned = false;
        List<String> problems = new ArrayList<String>();
        for (File file : classes) {
            if (file.getPath().contains(File.separator + "epg" + File.separator)) epgScanned = true;
            for (String violation : violations(read(file))) problems.add(file.getName() + " -> " + violation);
        }
        assertTrue("the EPG package is scanned", epgScanned);
        assertEquals("API 26+ references in backend classes", "[]", problems.toString());
    }
}
