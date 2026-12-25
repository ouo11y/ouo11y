package dev.ouo.sdk.core

import java.util.UUID
import org.json.JSONObject

/** 32 lowercase hex characters, the id form every ouo reader expects. */
fun newId(): String = UUID.randomUUID().toString().replace("-", "")

enum class EndReason(val wire: String) {
  INACTIVITY("inactivity"), MAX_DURATION("max_duration"), BACKGROUND("background"), CRASH("crash"),
  TERMINATED("terminated"), MANUAL("manual"), SHUTDOWN("shutdown")
}

/** The user `setUser` gave, with their attributes (N94). */
data class User(val id: String, val attributes: Attrs = emptyMap()) {
  fun toJson(): String = JSONObject().put("id", id).put("attributes", JSONObject(attributes)).toString()

  companion object {
    fun parse(raw: String?): User? = runCatching {
      val o = JSONObject(raw ?: return null)
      val attrs = o.optJSONObject("attributes")
      val map = attrs?.keys()?.asSequence()?.associateWith { attrs.get(it) } ?: emptyMap()
      o.optString("id").takeIf { it.isNotEmpty() }?.let { User(it, UserAttributes.clean(map).first) }
    }.getOrNull()
  }
}

/**
 * One session. Wall-clock times are what is recorded and persisted; the `mono` times decide expiry
 * while the process lives, so moving the device clock neither ends nor prolongs a session.
 */
class Session(val id: String, val startedAt: Long, @Volatile var serviceVersion: String, val sampled: Boolean) {
  @Volatile var lastActivity = startedAt
  @Volatile var userId = ""
  /** Known once the previous run's record was read: records read it when they are written, not when they are made. */
  @Volatile var previousId: String? = null
  @Volatile var backgroundAt: Long? = null
  @Volatile var endedAt: Long? = null
  @Volatile var endReason: String? = null

  internal var monoStart = 0L
  internal var monoActivity = 0L
  internal var monoBackground: Long? = null

  fun toJson(): String = JSONObject()
    .put("id", id).put("startedAt", startedAt).put("lastActivity", lastActivity).put("userId", userId)
    .put("serviceVersion", serviceVersion).put("sampled", sampled)
    .putOpt("previousId", previousId).putOpt("backgroundAt", backgroundAt).putOpt("endedAt", endedAt).putOpt("endReason", endReason)
    .toString()

  companion object {
    private val ID = Regex("^[0-9a-f]{32}$")

    fun parse(raw: String?): Session? = runCatching {
      val o = JSONObject(raw ?: return null)
      val id = o.getString("id")
      if (!ID.matches(id)) return null
      val startedAt = o.getLong("startedAt")
      Session(id, startedAt, o.optString("serviceVersion", "unknown"), o.optBoolean("sampled", true)).apply {
        lastActivity = o.optLong("lastActivity", startedAt)
        userId = o.optString("userId")
        previousId = o.optString("previousId").ifEmpty { null }
        backgroundAt = if (o.has("backgroundAt")) o.getLong("backgroundAt") else null
        endedAt = if (o.has("endedAt")) o.getLong("endedAt") else null
      }
    }.getOrNull()
  }
}

/** What the crash report of the previous run says about its session. */
data class CrashMarker(val sessionId: String, val at: Long, val startedAt: Long?)

/**
 * The session rules of the mobile SDKs (sdk-spec section 5, as `@ouo11y/react-native` runs them):
 * a cold start always starts a new session and ends the previous run's; 30 minutes without activity,
 * 15 minutes in the background or 4 hours end it; activity starts the next one, linked by
 * `session.previous_id`; telemetry never starts one. Its state is in memory, so an id is there as
 * soon as [start] returns; reading the previous run ([resolve]) and every write happen on the worker.
 */
class SessionManager(
  private val store: Store,
  private val worker: Worker,
  private val clock: Clock,
  private val limits: Limits,
  private val sampleRate: Double,
  /** Read when a session starts: the app's version may be resolved after `start`. */
  private val serviceVersion: () -> String,
  /** `session.start` / `session.end`. Called under the lock, which the app's threads wait for: it must only queue. */
  private val onEvent: (Event) -> Unit,
  /** The current session changed; null when it ended and none replaced it. Must not call back. */
  private val onChange: (Session?) -> Unit,
) {
  data class Event(val name: String, val session: Session, val attributes: Attrs, val timeMs: Long)

  data class Limits(val inactivityMs: Long, val maxDurationMs: Long, val backgroundMs: Long)

  /** The session and user a record belongs to, taken when it is made. [early]: before the previous run's user was read. */
  class Stamp(val session: Session?, val user: User?, val early: Boolean)

  private var current: Session? = null
  private var lastEnded: Session? = null
  private var user: User? = null
  private var userTouched = false
  private var resolved = false
  private var suspended = false
  private var orphanId: String? = null
  private var lastPersist = Long.MIN_VALUE
  private var cancelTimer: () -> Unit = {}
  /** While [resolve] runs its events are collected, so the worker writes them without holding the lock. */
  private var collected: MutableList<Event>? = null

  private fun emit(e: Event) {
    collected?.add(e) ?: onEvent(e)
  }

  /** [foreground] false: a push or a job started the process; no session until the app is used (LIF-13). */
  @Synchronized
  fun start(foreground: Boolean, initialUser: User? = null) {
    if (initialUser != null) {
      user = initialUser
      userTouched = true
    }
    if (foreground && current == null) create(emit = false)
  }

  /**
   * On the worker, once: ends what the previous run left open, adopts its user, then starts this
   * run's session on the record. Returns the events in order, for the worker to write before
   * anything queued meanwhile. [crash]: the previous run's crash or termination. The lock is never
   * held over a file: the main thread waits for it.
   */
  fun resolve(crash: CrashMarker?): List<Event> {
    val storedUser = User.parse(store.read(USER))
    val before = Session.parse(store.read(SESSION))
    val events = ArrayList<Event>(4)
    val (write, writeUser) = synchronized(this) {
      if (resolved) return emptyList()
      collected = events
      try {
        resolveLocked(storedUser, before, crash)
      } finally {
        collected = null
      }
      current to user.takeIf { userTouched }
    }
    write?.let { store.write(SESSION, it.toJson()) }
    writeUser?.let { store.write(USER, it.toJson()) }
    return events
  }

  private fun resolveLocked(storedUser: User?, before: Session?, crash: CrashMarker?) {
    val now = clock.now()
    if (!userTouched) user = storedUser
    val mine = current
    if (mine != null) {
      if (mine.userId.isEmpty()) mine.userId = user?.id ?: ""
      mine.serviceVersion = serviceVersion()
    }
    val start = mine?.startedAt ?: now
    if (before != null) {
      if (before.endedAt == null) {
        endPrevious(before, crash?.takeIf { it.sessionId.isEmpty() || it.sessionId == before.id }, start)
      }
      lastEnded = lastEnded ?: before
    }
    // The process died before its session reached the disk: rebuilt from the crash report (N52).
    if (crash != null && crash.sessionId.isNotEmpty() && crash.sessionId != before?.id && crash.sessionId != mine?.id) {
      val at = minOf(crash.at, start)
      val lost = Session(crash.sessionId, crash.startedAt?.takeIf { it in 1..at } ?: at, before?.serviceVersion ?: serviceVersion(), Sampling.sampled(crash.sessionId, sampleRate, Sampling.SESSION))
      lost.lastActivity = at
      lost.userId = user?.id ?: ""
      lost.previousId = before?.id
      emitStart(lost)
      finish(lost, EndReason.CRASH, at)
      lastEnded = lost
    }
    resolved = true
    if (mine != null) {
      if (mine.previousId == null) mine.previousId = lastEnded?.takeIf { it !== mine }?.id
      emitStart(mine)
    }
  }

  /** What a record made now belongs to. An expired session is ended here, and none is started. */
  @Synchronized
  fun stamp(): Stamp = Stamp(active(), user, !resolved && !userTouched)

  @Synchronized
  fun active(): Session? {
    val s = current ?: return null
    val reason = expired(s) ?: return s
    expire(s, reason)
    return current
  }

  /** The session of a bypass record made while none is valid: the last one, or an id made for the purpose (SES-10). */
  @Synchronized
  fun lastId(): String = current?.id ?: lastEnded?.id ?: orphanId ?: newId().also { orphanId = it }

  @Synchronized
  fun lastSampled(): Boolean = (current ?: lastEnded)?.sampled ?: true

  @Synchronized
  fun last(): Session? = current ?: lastEnded

  /** The session a report names, while this launch knows it: the running one or the one before. */
  @Synchronized
  fun known(id: String): Session? = current?.takeIf { it.id == id } ?: lastEnded?.takeIf { it.id == id }

  @Synchronized
  fun user(): User? = user

  @Synchronized
  fun setUser(next: User?) {
    user = next
    userTouched = true
    val s = current
    s?.userId = next?.id ?: ""
    worker.post {
      if (next == null) store.delete(USER) else store.write(USER, next.toJson())
      if (s != null) persist(s)
    }
  }

  /** The user did something: keeps the session alive, or starts the next one. */
  @Synchronized
  fun touch() {
    if (suspended) return
    val s = active() ?: create(emit = true)
    s.monoActivity = clock.mono()
    s.lastActivity = clock.now()
    if (s.monoActivity - lastPersist >= PERSIST_THROTTLE_MS) queuePersist(s)
  }

  @Synchronized
  fun background() {
    if (suspended) return
    val s = active() ?: return
    if (s.monoBackground != null) return
    s.monoBackground = clock.mono()
    s.backgroundAt = clock.now()
    queuePersist(s)
    schedule()
  }

  @Synchronized
  fun foreground() {
    if (suspended) return
    active()?.let {
      it.monoBackground = null
      it.backgroundAt = null
      queuePersist(it)
    }
    touch()
    schedule()
  }

  @Synchronized
  fun restart() {
    // Before `resolve` this run's session has only just started.
    if (suspended || !resolved) return
    current?.let { end(it, EndReason.MANUAL, clock.now()) }
    create(emit = true)
  }

  @Synchronized
  fun shutdown() {
    current?.let { end(it, EndReason.SHUTDOWN, clock.now()) }
    cancelTimer()
    suspended = true
  }

  /** Consent denied (PRV-4): forgotten without a `session.end`; the session a later grant starts has no previous id. */
  @Synchronized
  fun forget() {
    suspended = true
    cancelTimer()
    current = null
    lastEnded = null
    orphanId = null
    user = null
    userTouched = true
    onChange(null)
  }

  @Synchronized
  fun resume(foreground: Boolean) {
    if (!suspended) return
    suspended = false
    if (foreground && current == null) create(emit = true)
  }

  // ---- internals, under the lock ----

  private fun create(emit: Boolean): Session {
    val now = clock.now()
    val id = newId()
    val s = Session(id, now, serviceVersion(), Sampling.sampled(id, sampleRate, Sampling.SESSION))
    s.userId = user?.id ?: ""
    s.previousId = lastEnded?.id
    s.monoStart = clock.mono()
    s.monoActivity = s.monoStart
    current = s
    // Before `resolve` it is written and announced there, after the previous run's record was read.
    if (resolved) {
      queuePersist(s)
      if (emit) emitStart(s)
    }
    schedule()
    onChange(s)
    return s
  }

  private fun emitStart(s: Session) {
    val a = LinkedHashMap<String, Any>()
    a["session.id"] = s.id
    a["ouo.session.started_at"] = s.startedAt
    a["ouo.session.sample_rate"] = sampleRate
    if (s.userId.isNotEmpty()) a["user.id"] = s.userId
    s.previousId?.let { a["session.previous_id"] = it }
    emit(Event("session.start", s, a, s.startedAt))
  }

  private fun deadlines(s: Session): List<Pair<EndReason, Long>> = listOfNotNull(
    EndReason.INACTIVITY to s.monoActivity + limits.inactivityMs,
    EndReason.MAX_DURATION to s.monoStart + limits.maxDurationMs,
    s.monoBackground?.let { EndReason.BACKGROUND to it + limits.backgroundMs },
  )

  private fun expired(s: Session): EndReason? =
    deadlines(s).minByOrNull { it.second }?.takeIf { clock.mono() >= it.second }?.first

  /** At the maximum duration with the user present the next session starts at once (SES-9), else with the next activity. */
  private fun expire(s: Session, reason: EndReason) {
    val deadline = deadlines(s).first { it.first == reason }.second
    end(s, reason, maxOf(s.startedAt, clock.now() - (clock.mono() - deadline)))
    if (reason == EndReason.MAX_DURATION && s.monoBackground == null) create(emit = true)
  }

  private fun end(s: Session, reason: EndReason, at: Long) {
    current = null
    lastEnded = s
    cancelTimer()
    finish(s, reason, at)
    queuePersist(s)
    onChange(null)
  }

  private fun endPrevious(s: Session, crash: CrashMarker?, now: Long) {
    val ends = listOfNotNull(
      EndReason.INACTIVITY to s.lastActivity + limits.inactivityMs,
      EndReason.MAX_DURATION to s.startedAt + limits.maxDurationMs,
      s.backgroundAt?.let { EndReason.BACKGROUND to it + limits.backgroundMs },
    )
    val first = ends.minByOrNull { it.second }!!
    val (reason, at) = when {
      crash != null -> EndReason.CRASH to minOf(crash.at, now)
      now >= first.second -> first
      else -> EndReason.TERMINATED to minOf(s.lastActivity, now)
    }
    finish(s, reason, maxOf(s.startedAt, at))
  }

  private fun finish(s: Session, reason: EndReason, at: Long) {
    s.endedAt = at
    s.endReason = reason.wire
    s.backgroundAt = null
    val a = LinkedHashMap<String, Any>()
    a["session.id"] = s.id
    a["ouo.session.end_reason"] = reason.wire
    a["ouo.session.duration_ms"] = maxOf(0L, at - s.startedAt)
    a["ouo.session.started_at"] = s.startedAt
    a["ouo.session.ended_at"] = at
    if (s.userId.isNotEmpty()) a["user.id"] = s.userId
    a["service.version"] = s.serviceVersion
    s.previousId?.let { a["session.previous_id"] = it }
    emit(Event("session.end", s, a, at))
  }

  private fun schedule() {
    cancelTimer()
    val s = current ?: return
    val at = deadlines(s).minOf { it.second }
    cancelTimer = worker.schedule(at - clock.mono()) { synchronized(this) { if (current === s && active() === s) schedule() } }
  }

  private fun queuePersist(s: Session) {
    lastPersist = clock.mono()
    if (resolved) worker.post { persist(s) }
  }

  /** On the worker. */
  private fun persist(s: Session) {
    // A session that ended meanwhile is written too: the next launch must not end it again. An
    // older one never overwrites a newer.
    val newest = synchronized(this) { if (suspended && current == null && lastEnded == null) null else current ?: lastEnded }
    if (newest === s) store.write(SESSION, s.toJson())
  }

  companion object {
    const val SESSION = "session.json"
    const val USER = "user.json"
    const val PERSIST_THROTTLE_MS = 5_000L
  }
}
