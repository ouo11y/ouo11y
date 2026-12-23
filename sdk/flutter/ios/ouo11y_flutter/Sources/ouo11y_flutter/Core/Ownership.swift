/// One Flutter engine, as the ownership rule sees it.
protocol EngineClient: AnyObject {
    /// The engine can show something: on iOS, the app is not in the background.
    var hasScreen: Bool { get }
    /// Tells the engine's Dart side to call `attach` again.
    func ownershipAvailable()
}

/// Which engine of the process owns the SDK (ADR-0032 decision 2): the first one that asks while it
/// has a screen, until it is destroyed or gives the ownership back. Main thread only.
final class Ownership {
    enum Answer: Equatable {
        /// `first`: nobody owned the SDK before in this process.
        case granted(first: Bool)
        case otherEngine
        case headless
    }

    private struct Waiting {
        weak var client: EngineClient?
    }

    private(set) weak var owner: EngineClient?
    private var waiting: [Waiting] = []
    private var granted = false

    func attach(_ client: EngineClient) -> Answer {
        if let owner, owner !== client {
            wait(client)
            return .otherEngine
        }
        // The owner keeps the SDK without a screen: a hot restart can come at any time.
        guard owner === client || client.hasScreen else {
            wait(client)
            return .headless
        }
        forget(client)
        owner = client
        defer { granted = true }
        return .granted(first: !granted)
    }

    /// The client gave the ownership back or its engine is gone. Every waiting engine with a screen is
    /// told; the first to answer gets it, the others wait again.
    func release(_ client: EngineClient) {
        forget(client)
        guard owner === client else { return }
        owner = nil
        waiting.compactMap(\.client).filter(\.hasScreen).forEach { $0.ownershipAvailable() }
    }

    /// The client got a screen: told when it was refused for the lack of one and nobody owns the SDK.
    func screenArrived(_ client: EngineClient) {
        guard owner == nil, waiting.contains(where: { $0.client === client }) else { return }
        client.ownershipAvailable()
    }

    private func wait(_ client: EngineClient) {
        forget(client)
        waiting.append(Waiting(client: client))
    }

    private func forget(_ client: EngineClient) {
        waiting.removeAll { $0.client == nil || $0.client === client }
    }
}
