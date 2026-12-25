import XCTest

/// The touches of the `journey` scenario, as a user makes them. The other scenarios need none:
/// ../run.mjs starts and stops the app itself. Environment (`TEST_RUNNER_` + the name for xcodebuild):
/// GOLDEN_APP, GOLDEN_ARGS (JSON), GOLDEN_OUT.
final class JourneyTests: XCTestCase {
    func testJourney() throws {
        let env = ProcessInfo.processInfo.environment
        let app = XCUIApplication(bundleIdentifier: try XCTUnwrap(env["GOLDEN_APP"]))
        app.launchArguments = try JSONDecoder().decode([String].self, from: Data(try XCTUnwrap(env["GOLDEN_ARGS"]).utf8))
        app.launch()
        let open = app.descendants(matching: .any)["open-products"].firstMatch
        XCTAssert(open.waitForExistence(timeout: 20))
        // Where the four kinds of content are, for the mask check on the recorded frame.
        var frames: [String: [CGFloat]] = [:]
        for kind in ["text", "inputs", "images", "web_views"] {
            let f = app.descendants(matching: .any)["mask-\(kind)"].firstMatch.frame
            frames[kind] = [f.minX, f.minY, f.width, f.height]
        }
        frames["screen"] = [0, 0, app.frame.width, app.frame.height]
        try JSONEncoder().encode(frames).write(to: URL(fileURLWithPath: try XCTUnwrap(env["GOLDEN_OUT"]) + "/frames.json"))
        sleep(3)
        open.tap()
        sleep(3)
        app.descendants(matching: .any)["product-1"].firstMatch.press(forDuration: 0.9)
        sleep(3)
        let items = app.descendants(matching: .any)["cart-items"].firstMatch
        items.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.8)).press(forDuration: 0.01, thenDragTo: items.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.2)))
        sleep(1)
        app.descendants(matching: .any)["finish"].firstMatch.tap()
        sleep(6)
        XCUIDevice.shared.press(.home)
        sleep(4)
        app.terminate()
    }
}
