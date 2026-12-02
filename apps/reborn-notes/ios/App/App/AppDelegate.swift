import UIKit
import Capacitor
import Security

/**
 * App-level setup only. The app runs on the UIScene life cycle (required for
 * apps built with the iOS 27 SDK), so the window, URL / universal-link opens
 * and the foreground / background callbacks belong to SceneDelegate; UIKit no
 * longer calls their AppDelegate counterparts.
 */
@UIApplicationMain
class AppDelegate: UIResponder, UIApplicationDelegate {

    func application(_ application: UIApplication, didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]?) -> Bool {
        AppDelegate.clearKeychainLeftByPreviousInstall()
        AppDelegate.excludeWebDataFromBackup()
        return true
    }

    /// The single window scene, configured by Info.plist's
    /// `UIApplicationSceneManifest` ("Default Configuration": SceneDelegate +
    /// Main.storyboard). Naming the delegate class here as well keeps the scene
    /// wired even if the manifest entry is edited.
    func application(_ application: UIApplication, configurationForConnecting connectingSceneSession: UISceneSession, options: UIScene.ConnectionOptions) -> UISceneConfiguration {
        let configuration = UISceneConfiguration(name: "Default Configuration", sessionRole: connectingSceneSession.role)
        configuration.delegateClass = SceneDelegate.self
        return configuration
    }

    /// UserDefaults (Library/Preferences) goes with the app when it is deleted,
    /// so these two flags describe this install only.
    private static let installRanKey = "eu.reapps.installRan"
    private static let keychainClearPendingKey = "eu.reapps.keychainClearPending"

    /// Drop the Keychain entries a previous install of the app left behind.
    ///
    /// iOS deletes an app's files with the app but keeps its Keychain items.
    /// The secure storage plugin keeps the session refresh token and the
    /// master key there, so a reinstalled app found the old session: it
    /// showed "Session expired" with an empty username (the username lived in
    /// the deleted web storage), and with a token the server still accepts it
    /// would have opened the previous account without the password, past an
    /// App Lock whose setting was deleted with the files.
    ///
    /// A first launch after installing is told apart by what goes with the
    /// files: no `installRanKey` and no WebKit store (Library/WebKit, created
    /// by the web view and by `excludeWebDataFromBackup`, so this runs
    /// first). No flag but a store = the first launch of an update from a
    /// version without the flag: the session stays, only the flag is written.
    /// A failed delete is retried on the next launch (`keychainClearPendingKey`),
    /// because by then the store exists.
    private static func clearKeychainLeftByPreviousInstall() {
        let defaults = UserDefaults.standard
        if defaults.bool(forKey: installRanKey) { return }
        let fileManager = FileManager.default
        let webStore = fileManager.urls(for: .libraryDirectory, in: .userDomainMask).first?
            .appendingPathComponent("WebKit", isDirectory: true)
        let hasWebStore = webStore.map { fileManager.fileExists(atPath: $0.path) } ?? true
        if !hasWebStore || defaults.bool(forKey: keychainClearPendingKey) {
            let query: [String: Any] = [
                kSecClass as String: kSecClassGenericPassword,
                kSecAttrSynchronizable as String: kSecAttrSynchronizableAny
            ]
            let status = SecItemDelete(query as CFDictionary)
            guard status == errSecSuccess || status == errSecItemNotFound else {
                NSLog("re/notes: could not clear the Keychain left by a previous install: \(status)")
                defaults.set(true, forKey: keychainClearPendingKey)
                return
            }
            defaults.removeObject(forKey: keychainClearPendingKey)
        }
        defaults.set(true, forKey: installRanKey)
    }

    /// Keep decrypted local state out of iCloud/Finder device backups.
    ///
    /// The Zero Knowledge invariant is that only ciphertext ever leaves the
    /// device. WKWebView's store (Library/WebKit) holds IndexedDB with
    /// decrypted shadow indexes (note titles, folder names used for
    /// sort/filter) plus the access token in localStorage, and the shared
    /// cookie jar (Library/Cookies) holds the refresh/session cookies the API
    /// sets for native clients too. Both live inside the default backup scope,
    /// so without the exclusion flag that plaintext would ride every backup.
    ///
    /// The flag is a per-item resource value and WebKit can recreate its
    /// store, so it is re-applied on every launch; on a fresh install the
    /// directories are created first so the flag lands before WebKit's first
    /// write. Restore cost is nil by design: a restored device gets a fresh
    /// login and re-syncs ciphertext from the server (the master key and
    /// refresh token live in the Keychain as ThisDeviceOnly; the sanctioned
    /// local backup is the app's phrase-encrypted portable backup).
    private static func excludeWebDataFromBackup() {
        let fileManager = FileManager.default
        guard let library = fileManager.urls(for: .libraryDirectory, in: .userDomainMask).first else { return }
        for name in ["WebKit", "Cookies"] {
            var directory = library.appendingPathComponent(name, isDirectory: true)
            if !fileManager.fileExists(atPath: directory.path) {
                do {
                    try fileManager.createDirectory(at: directory, withIntermediateDirectories: true)
                } catch {
                    NSLog("re/notes: could not create \(name) for backup exclusion: \(error)")
                    continue
                }
            }
            do {
                var values = URLResourceValues()
                values.isExcludedFromBackup = true
                try directory.setResourceValues(values)
            } catch {
                NSLog("re/notes: could not exclude \(name) from backup: \(error)")
            }
        }
    }
}
