import XCTest

/// Drives the app with real touches. run.sh passes the host of the tap as TAP_HOST.
final class JourneyTests: XCTestCase {
    private var expectsCrash = false

    /// XCTest fails a test whose app crashes; in testCrash the crash is the point.
    override func record(_ issue: XCTIssue) {
        if expectsCrash, issue.compactDescription.hasSuffix("com.example.teashop crashed") { return }
        super.record(issue)
    }

    private func launch(_ arguments: [String]) -> XCUIApplication {
        let app = XCUIApplication()
        app.launchArguments = ["-host", ProcessInfo.processInfo.environment["TAP_HOST"] ?? "http://127.0.0.1:4700"] + arguments
            + ["-AppleLocale", "en_US", "-AppleLanguages", "(en-US)"]
        app.launchEnvironment["TZ"] = "UTC" // the SDK sends the time zone; keep the machine's out of the fixtures
        app.launch()
        return app
    }

    /// Fixed pauses: replay takes at most one frame a second and the queues flush every 5 s.
    private func pause(_ seconds: Double) { Thread.sleep(forTimeInterval: seconds) }

    private func journey(_ arguments: [String]) {
        let app = launch(arguments)
        pause(3)
        app.buttons["Open product"].tap()
        pause(1.5)
        app.buttons["Add to cart"].tap()
        pause(1.5)
        for _ in 0 ..< 4 { app.buttons["Zoom"].tap() }
        app.buttons["Refresh stock"].tap()
        app.buttons["Check stock"].tap()
        pause(2)
        app.navigationBars.buttons.element(boundBy: 0).tap()
        pause(1.5)
        app.buttons["Open checkout"].tap()
        pause(1)
        app.textFields["Name"].tap()
        app.textFields["Name"].typeText("Ada Example")
        app.buttons["Done"].tap()
        app.switches["Gift"].firstMatch.tap()
        app.buttons["Large"].tap()
        app.buttons["Log in"].tap()
        app.buttons["Restore cart"].tap()
        app.buttons["Place order"].tap()
        pause(2)
        XCUIDevice.shared.press(.home)
        pause(4)
        app.activate()
        pause(2)
        app.navigationBars.buttons.element(boundBy: 0).tap()
        pause(1)
        app.buttons["Open offers"].tap()
        pause(1)
        app.buttons["Save offer"].tap()
        pause(7)
        XCUIDevice.shared.press(.home)
        pause(4)
    }

    func testJourney() {
        let env = ProcessInfo.processInfo.environment
        journey(["-replay", env["REPLAY"] ?? "screenshot", "-mask", env["MASK"] ?? "YES"])
    }

    /// Two crashes, each reported by the next launch: a Swift trap, then an uncaught NSException.
    func testCrash() {
        expectsCrash = true
        let arguments = ["-replay", "screenshot"]
        for button in ["Crash", "Crash NSException"] {
            let app = launch(arguments)
            pause(6)
            app.buttons["Open product"].tap()
            pause(1)
            app.buttons["Add to cart"].tap()
            app.navigationBars.buttons.element(boundBy: 0).tap()
            pause(1)
            app.buttons[button].tap()
            XCTAssertTrue(app.wait(for: .notRunning, timeout: 15))
        }
        _ = launch(arguments)
        pause(8)
        XCUIDevice.shared.press(.home)
        pause(3)
    }

    /// The tap answers 500 to the first requests (run.sh): what a retry looks like.
    func testRetry() {
        let app = launch(["-replay", "screenshot"])
        pause(2)
        app.buttons["Open product"].tap()
        pause(1)
        app.buttons["Add to cart"].tap()
        pause(20)
        XCUIDevice.shared.press(.home)
        pause(3)
    }
}
