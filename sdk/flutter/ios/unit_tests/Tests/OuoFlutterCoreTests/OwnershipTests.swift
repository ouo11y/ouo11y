@testable import OuoFlutterCore
import XCTest

final class OwnershipTests: XCTestCase {
    private final class Engine: EngineClient {
        var hasScreen: Bool
        var told = 0
        init(screen: Bool = true) { hasScreen = screen }
        func ownershipAvailable() { told += 1 }
    }

    func testTheFirstEngineWithAScreenOwnsAndAHotRestartKeepsIt() {
        let o = Ownership()
        let a = Engine(), b = Engine()
        XCTAssertEqual(o.attach(a), .granted(first: true))
        XCTAssertEqual(o.attach(b), .otherEngine)
        a.hasScreen = false
        XCTAssertEqual(o.attach(a), .granted(first: false))
        XCTAssertEqual(b.told, 0)
    }

    func testAReleaseTellsWaitingEnginesThatHaveAScreen() {
        let o = Ownership()
        let a = Engine(), b = Engine(), headless = Engine(screen: false)
        _ = o.attach(a)
        _ = o.attach(b)
        XCTAssertEqual(o.attach(headless), .otherEngine)
        o.release(a)
        XCTAssertEqual([a.told, b.told, headless.told], [0, 1, 0])
        XCTAssertEqual(o.attach(b), .granted(first: false))
        o.release(a)
        XCTAssertTrue(o.owner === b)
    }

    func testAHeadlessEngineIsRefusedUntilItsScreenArrives() {
        let o = Ownership()
        let a = Engine(screen: false)
        o.screenArrived(a)
        XCTAssertEqual(a.told, 0)
        XCTAssertEqual(o.attach(a), .headless)
        a.hasScreen = true
        o.screenArrived(a)
        XCTAssertEqual(a.told, 1)
        XCTAssertEqual(o.attach(a), .granted(first: true))
        o.screenArrived(a)
        XCTAssertEqual(a.told, 1)
    }

    func testAnEngineThatWentAwayIsNotToldAndDoesNotHoldTheOwnership() {
        let o = Ownership()
        var a: Engine? = Engine()
        let b = Engine()
        _ = o.attach(a!)
        _ = o.attach(b)
        o.release(b)
        a = nil
        XCTAssertNil(o.owner)
        XCTAssertEqual(o.attach(b), .granted(first: false))
        XCTAssertEqual(b.told, 0)
    }
}
