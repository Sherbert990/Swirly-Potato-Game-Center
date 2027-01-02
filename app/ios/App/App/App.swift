import SwiftUI
import Capacitor

@main
struct CapacitorApp: App {
    @UIApplicationDelegateAdaptor(AppDelegate.self) var appDelegate

    var body: some Scene {
        WindowGroup {
            // The pages stay clear of the clock, the notch and the line at the bottom: the games
            // draw right up to the edges and would put their buttons underneath.
            ZStack {
                Color(red: 14 / 255, green: 18 / 255, blue: 38 / 255).ignoresSafeArea()
                CapacitorView().ignoresSafeArea(.keyboard)
            }
                .preferredColorScheme(.dark)   // white clock and battery on that dark edge
                .onOpenURL { url in
                    SceneDelegateProxy.shared.handle(openURL: url)
                }
                .onContinueUserActivity(NSUserActivityTypeBrowsingWeb) { activity in
                    SceneDelegateProxy.shared.handle(userActivity: activity)
                }
        }
    }
}
