import XCTest

/// Drives the app with real touches. run.sh passes the tap as TAP_HOST and the shop's backend as API_HOST.
final class JourneyTests: XCTestCase {
    private var expectsCrash = false

    /// XCTest fails a test whose app crashes; in testCrash and testHangFatal it is the point.
    override func record(_ issue: XCTIssue) {
        if expectsCrash, issue.compactDescription.hasSuffix("com.example.teashop crashed") { return }
        super.record(issue)
    }

    private func launch(_ arguments: [String] = []) -> XCUIApplication {
        let env = ProcessInfo.processInfo.environment
        let app = XCUIApplication()
        app.launchArguments = ["-host", env["TAP_HOST"] ?? "http://127.0.0.1:4700", "-api", env["API_HOST"] ?? "http://127.0.0.1:4790"]
            + arguments + ["-AppleLocale", "en_US", "-AppleLanguages", "(en-US)"]
        app.launchEnvironment["TZ"] = "UTC" // the SDK sends the time zone; keep the machine's out of the fixtures
        app.launch()
        return app
    }

    /// Fixed pauses: a batch closes after 3 s and the first upload comes some seconds later.
    private func pause(_ seconds: Double) { Thread.sleep(forTimeInterval: seconds) }

    private func back(_ app: XCUIApplication) {
        app.navigationBars.buttons.element(boundBy: 0).tap()
        pause(1)
    }

    /// Lets the SDK upload what it has, then sends the app to the background.
    private func finish() {
        pause(12)
        XCUIDevice.shared.press(.home)
        pause(6)
    }

    func testJourney() {
        let app = launch(["-privacy", ProcessInfo.processInfo.environment["PRIVACY"] ?? "mask-all"])
        pause(3)
        app.buttons["Open product"].tap()
        pause(1.5)
        app.buttons["Add to cart"].tap()
        pause(1)
        for _ in 0 ..< 4 { app.buttons["Zoom"].tap() }
        app.buttons["Refresh stock"].tap()
        pause(1)
        app.buttons["Check stock"].tap()
        app.swipeUp()
        app.swipeDown()
        pause(1)
        back(app)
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
        back(app)
        app.buttons["Sort teas"].tap()
        pause(2)
        app.buttons["Open offers"].tap()
        pause(1)
        app.buttons["Save offer"].tap()
        finish()
    }

    /// Two crashes, each reported by the next launch: a Swift trap, then an uncaught NSException.
    func testCrash() {
        expectsCrash = true
        for button in ["Crash", "Crash NSException"] {
            let app = launch()
            pause(4)
            app.buttons["Open product"].tap()
            pause(1)
            app.buttons["Add to cart"].tap()
            back(app)
            app.buttons["Sort teas"].tap()
            pause(2)
            app.buttons[button].tap()
            XCTAssertTrue(app.wait(for: .notRunning, timeout: 15))
        }
        _ = launch()
        finish()
    }

    /// The app is killed while its main thread hangs; the next launch reports the hang as fatal.
    func testHangFatal() {
        expectsCrash = true
        let app = launch()
        pause(4)
        app.buttons["Freeze"].tap()
        XCTAssertTrue(app.wait(for: .notRunning, timeout: 15))
        _ = launch()
        finish()
    }

    /// The tap answers 500 to the first requests (run.sh): what a retry looks like.
    func testRetry() {
        let app = launch()
        pause(2)
        app.buttons["Open product"].tap()
        pause(1)
        app.buttons["Add to cart"].tap()
        pause(30)
        finish()
    }

    /// The app ends the session itself; the next interaction starts a new one.
    func testStopSession() {
        let app = launch()
        pause(3)
        app.buttons["Open product"].tap()
        pause(1)
        back(app)
        app.buttons["Log out"].tap()
        pause(4)
        app.buttons["Open product"].tap()
        pause(1)
        app.buttons["Add to cart"].tap()
        finish()
    }
}
