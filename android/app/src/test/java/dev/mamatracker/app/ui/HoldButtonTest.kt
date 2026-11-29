package dev.mamatracker.app.ui

import android.animation.ValueAnimator
import android.content.Context
import android.os.SystemClock
import android.view.MotionEvent
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Test
import org.junit.runner.RunWith
import android.os.Looper
import org.robolectric.Shadows.shadowOf
import java.time.Duration

@RunWith(AndroidJUnit4::class)
class HoldButtonTest {
    private val button = HoldButton(ApplicationProvider.getApplicationContext<Context>())
    private var confirmed = 0

    init {
        button.onConfirmed = { confirmed++ }
        button.layout(0, 0, 400, 400)
    }

    private fun touch(action: Int) {
        val t = SystemClock.uptimeMillis()
        button.dispatchTouchEvent(MotionEvent.obtain(t, t, action, 200f, 200f, 0))
    }

    @After
    fun restoreAnimationScale() = setAnimationScale(1f)

    /** ValueAnimator.setDurationScale is hidden; it is the system "animator duration scale". */
    private fun setAnimationScale(scale: Float) {
        ValueAnimator::class.java.getMethod("setDurationScale", Float::class.javaPrimitiveType).invoke(null, scale)
    }

    /** Lets time pass one frame at a time, as on a phone. */
    private fun idle(ms: Long) {
        var left = ms
        while (left > 0) {
            val step = minOf(FRAME_MS, left)
            shadowOf(Looper.getMainLooper()).idleFor(Duration.ofMillis(step))
            left -= step
        }
    }

    @Test
    fun aFullHoldConfirmsOnce() {
        touch(MotionEvent.ACTION_DOWN)
        idle(1_600)
        touch(MotionEvent.ACTION_UP)
        assertEquals(1, confirmed)
    }

    @Test
    fun letGoEarlyAndNothingHappens() {
        touch(MotionEvent.ACTION_DOWN)
        idle(1_000)
        touch(MotionEvent.ACTION_UP)
        idle(1_000)
        assertEquals(0, confirmed)
    }

    @Test
    fun disabledIgnoresTouches() {
        button.isEnabled = false
        touch(MotionEvent.ACTION_DOWN)
        idle(2_000)
        assertEquals(0, confirmed)
    }

    @Test
    fun withAnimationsOffATapStillDoesNothing() {
        // Battery Saver, "Remove animations" and developer options set the scale to 0.
        setAnimationScale(0f)
        touch(MotionEvent.ACTION_DOWN)
        idle(100)
        assertEquals(0, confirmed)
        touch(MotionEvent.ACTION_UP)
        idle(2_000)
        assertEquals(0, confirmed)
    }

    @Test
    fun withAnimationsOffAFullHoldConfirmsOnce() {
        setAnimationScale(0f)
        touch(MotionEvent.ACTION_DOWN)
        idle(100)
        assertEquals(0, confirmed)
        idle(1_500)
        assertEquals(1, confirmed)
        touch(MotionEvent.ACTION_UP)
        idle(2_000)
        assertEquals(1, confirmed)
    }

    private companion object {
        const val FRAME_MS = 16L
    }
}
