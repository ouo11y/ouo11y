package dev.ouo.sdk.core

import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class ThreadWorkerTest {
  @Test
  fun closingRunsWhatIsQueuedAndNoTimer() {
    val guard = Guard()
    val worker = ThreadWorker(guard)
    val ran = CopyOnWriteArrayList<String>()
    val thread = arrayOfNulls<Thread>(1)
    val go = CountDownLatch(1)
    worker.post {
      thread[0] = Thread.currentThread()
      go.await()
    }
    worker.schedule(200) { ran.add("timer") }
    worker.post { ran.add("a") }
    worker.post { ran.add("b") }
    worker.close()
    go.countDown()
    Thread.sleep(50)
    thread[0]!!.join(5_000)
    assertFalse("the thread ended", thread[0]!!.isAlive)
    assertEquals(listOf("a", "b"), ran)
    assertFalse(worker.post { ran.add("late") })
    worker.close()
    Thread.sleep(300)
    assertEquals(listOf("a", "b"), ran)
  }

  @Test
  fun aFullQueueRefusesRecordsOnly() {
    val worker = ThreadWorker(Guard(), maxQueued = 2)
    val go = CountDownLatch(1)
    val busy = CountDownLatch(1)
    worker.post {
      busy.countDown()
      go.await()
    }
    assertTrue(busy.await(5, TimeUnit.SECONDS))
    assertTrue(worker.post(record = true) {})
    assertTrue(worker.post(record = true) {})
    assertFalse(worker.post(record = true) {})
    val done = CountDownLatch(1)
    assertTrue(worker.post { done.countDown() })
    go.countDown()
    assertTrue(done.await(5, TimeUnit.SECONDS))
    worker.close()
  }

  @Test
  fun aTaskThatThrowsDoesNotEndTheWorker() {
    val guard = Guard()
    val worker = ThreadWorker(guard)
    worker.post { error("x") }
    val done = CountDownLatch(1)
    worker.post { done.countDown() }
    assertTrue(done.await(5, TimeUnit.SECONDS))
    assertEquals(1, guard.errorCount)
    worker.close()
  }
}
