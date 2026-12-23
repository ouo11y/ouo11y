package dev.ouo.flutter

/** One Flutter engine, as the ownership rule sees it. */
internal interface EngineClient {
  /** The engine can show something: an activity is attached. */
  val hasScreen: Boolean

  /** Tells the engine's Dart side to call `attach` again. */
  fun ownershipAvailable()
}

/**
 * Which engine of the process owns the SDK (ADR-0032 decision 2): the first one that asks while it
 * has a screen, until it is destroyed or gives the ownership back. Main thread only.
 */
internal class Ownership {
  sealed class Answer {
    /** [first]: nobody owned the SDK before in this process. */
    data class Granted(val first: Boolean) : Answer()

    object OtherEngine : Answer()

    object Headless : Answer()
  }

  var owner: EngineClient? = null
    private set
  private val waiting = LinkedHashSet<EngineClient>()
  private var granted = false

  fun attach(client: EngineClient): Answer {
    if (owner != null && owner !== client) {
      waiting.add(client)
      return Answer.OtherEngine
    }
    // The owner keeps the SDK without a screen: a hot restart can come at any time.
    if (owner == null && !client.hasScreen) {
      waiting.add(client)
      return Answer.Headless
    }
    waiting.remove(client)
    owner = client
    return Answer.Granted(!granted).also { granted = true }
  }

  /**
   * The client gave the ownership back or its engine is gone. Every waiting engine with a screen is
   * told; the first to answer gets it, the others wait again.
   */
  fun release(client: EngineClient) {
    waiting.remove(client)
    if (owner !== client) return
    owner = null
    waiting.filter { it.hasScreen }.forEach { it.ownershipAvailable() }
  }

  /** The client got a screen: told when it was refused for the lack of one and nobody owns the SDK. */
  fun screenArrived(client: EngineClient) {
    if (owner == null && client in waiting) client.ownershipAvailable()
  }
}
