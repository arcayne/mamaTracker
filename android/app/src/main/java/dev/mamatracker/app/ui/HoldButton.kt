package dev.mamatracker.app.ui

import android.content.Context
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.RectF
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.util.AttributeSet
import android.view.MotionEvent
import android.view.View
import dev.mamatracker.app.R
import dev.mamatracker.app.core.Config

/**
 * The SOS button (spec 5.5): she presses and holds for about 1.5 seconds while a ring fills.
 * Letting go early does nothing, which guards against pocket presses.
 *
 * The hold is timed on the clock, not with an animator. Animators follow the system animation
 * scale, which is 0 under Battery Saver, "Remove animations" or developer options; an animator
 * would then end at once and a brush of the button would send an SOS.
 */
class HoldButton @JvmOverloads constructor(context: Context, attrs: AttributeSet? = null) : View(context, attrs) {
    var onConfirmed: () -> Unit = {}

    /** When the current press started, in [SystemClock.uptimeMillis]; [NOT_PRESSED] when none. */
    private var downAt = NOT_PRESSED
    private val confirm = Runnable { checkHold() }
    // Not View.postDelayed: a view that is not attached yet only queues it, and the timer must run.
    private val timer = Handler(Looper.getMainLooper())
    private val label = context.getString(R.string.sos_button)
    private val fill = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = Color.rgb(198, 40, 40) }
    private val ring = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        color = Color.WHITE
        style = Paint.Style.STROKE
        strokeCap = Paint.Cap.ROUND
    }
    private val text = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        color = Color.WHITE
        textAlign = Paint.Align.CENTER
        isFakeBoldText = true
    }
    private val arc = RectF()

    override fun setEnabled(enabled: Boolean) {
        super.setEnabled(enabled)
        if (!enabled) reset()
        alpha = if (enabled) 1f else 0.45f
    }

    override fun onTouchEvent(event: MotionEvent): Boolean {
        if (!isEnabled) return false
        when (event.actionMasked) {
            MotionEvent.ACTION_DOWN -> start()
            MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> reset()
        }
        return true
    }

    override fun onDetachedFromWindow() {
        reset()
        super.onDetachedFromWindow()
    }

    private fun start() {
        reset()
        downAt = SystemClock.uptimeMillis()
        timer.postDelayed(confirm, Config.SOS_HOLD_PRESS_MS)
        postInvalidateOnAnimation()
    }

    /** Confirms only while the finger is still down and the full hold time has passed. */
    private fun checkHold() {
        if (downAt == NOT_PRESSED) return
        val left = Config.SOS_HOLD_PRESS_MS - (SystemClock.uptimeMillis() - downAt)
        if (left > 0) {
            timer.postDelayed(confirm, left)
            return
        }
        reset()
        onConfirmed()
    }

    private fun reset() {
        timer.removeCallbacks(confirm)
        downAt = NOT_PRESSED
        invalidate()
    }

    override fun onDraw(canvas: Canvas) {
        val size = minOf(width, height).toFloat()
        val cx = width / 2f
        val cy = height / 2f
        val radius = size / 2f * 0.95f
        canvas.drawCircle(cx, cy, radius, fill)
        ring.strokeWidth = size * 0.05f
        val inset = radius - ring.strokeWidth
        arc.set(cx - inset, cy - inset, cx + inset, cy + inset)
        if (downAt != NOT_PRESSED) {
            // The ring only shows progress; checkHold decides. Redrawn every frame while held.
            val progress = ((SystemClock.uptimeMillis() - downAt).toFloat() / Config.SOS_HOLD_PRESS_MS).coerceIn(0f, 1f)
            if (progress > 0f) canvas.drawArc(arc, -90f, 360f * progress, false, ring)
            postInvalidateOnAnimation()
        }
        text.textSize = size * 0.2f
        canvas.drawText(label, cx, cy - (text.descent() + text.ascent()) / 2f, text)
    }

    private companion object {
        const val NOT_PRESSED = -1L
    }
}
