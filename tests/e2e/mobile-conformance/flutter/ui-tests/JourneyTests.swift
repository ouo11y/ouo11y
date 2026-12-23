import XCTest

/// The touches of the `journey` scenario on iOS, as a user makes them.
final class JourneyTests: XCTestCase {
  func testJourney() throws {
    let app = XCUIApplication(bundleIdentifier: "dev.ouo.golden")
    app.launchEnvironment["GOLDEN"] = try XCTUnwrap(ProcessInfo.processInfo.environment["GOLDEN"])
    app.launch()
    func find(_ name: String) -> XCUIElement {
      let e = app.descendants(matching: .any)[name].firstMatch
      XCTAssert(e.waitForExistence(timeout: 30), name)
      return e
    }
    let open = find("open-products")
    sleep(3)
    open.tap()
    sleep(3)
    find("product-1").press(forDuration: 0.9)
    sleep(3)
    let items = find("cart-items")
    items.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.8))
      .press(forDuration: 0.01, thenDragTo: items.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.2)))
    sleep(1)
    find("finish").tap()
    sleep(7)
    XCUIDevice.shared.press(.home)
    sleep(4)
    app.terminate()
  }
}
