# R8 rules for the release build (minifyEnabled true in app/build.gradle).
#
# Nothing app-specific needs a keep rule today. @capacitor/android ships
# consumer rules that keep every class extending com.getcapacitor.Plugin with
# all its members (FolderFsPlugin included: the bridge finds it by name and
# calls its @PluginMethod / @ActivityCallback methods by reflection) and the
# annotation types themselves. MainActivity is kept through the manifest.
#
# Add a rule here only for code R8 cannot see being used: reflection, JNI,
# or a class named in JS or config. Keep it narrow - a package-wide
# "-keep class x.** { *; }" lowers the obfuscation and optimization
# percentages Google Play measures for every bundle.

# Readable stack traces in Play's crash reports: keep line numbers and hide
# the original source file names (the mapping file restores class and method
# names).
-keepattributes SourceFile,LineNumberTable
-renamesourcefileattribute SourceFile
