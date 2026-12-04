package dev.gameplatform.sdk.internal

import android.animation.ValueAnimator
import android.content.Context
import android.graphics.Canvas
import android.graphics.LinearGradient
import android.graphics.Paint
import android.graphics.Path
import android.graphics.RectF
import android.graphics.Shader
import android.graphics.Typeface
import android.os.Build
import android.util.TypedValue
import android.view.View
import android.view.animation.LinearInterpolator

/** Visual motion never changes the real byte fraction. No timer fabricates loading progress. */
internal class GameLoadingProgressView(context: Context) : View(context) {
    var fraction: Float? = null
        private set
    val animationRunning: Boolean get() = animator?.isRunning == true
    private val density = resources.displayMetrics.density
    private val paint = Paint(Paint.ANTI_ALIAS_FLAG)
    private val rect = RectF()
    private val stripes = Path()
    private val fillClip = Path()
    private var fillShader: Shader? = null
    private var caption = "检查中"
    private var phase = 0f
    private var visibleToUser = false
    private var animator: ValueAnimator? = null

    init { importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_YES }

    fun render(value: Float?, text: String) {
        fraction = value?.coerceIn(0f, 1f)
        caption = text
        contentDescription = text
        updateAnimation()
        invalidate()
    }

    override fun onAttachedToWindow() {
        super.onAttachedToWindow()
        visibleToUser = isShown && windowVisibility == VISIBLE
        updateAnimation()
    }

    override fun onDetachedFromWindow() {
        visibleToUser = false
        stopAnimation()
        super.onDetachedFromWindow()
    }

    override fun onVisibilityAggregated(isVisible: Boolean) {
        super.onVisibilityAggregated(isVisible)
        visibleToUser = isVisible
        updateAnimation()
    }

    override fun onWindowVisibilityChanged(visibility: Int) {
        super.onWindowVisibilityChanged(visibility)
        // View's constructor can call this before our fields have initialized.
        visibleToUser = visibility == VISIBLE && isShown
        if (isAttachedToWindow) updateAnimation()
    }

    private fun updateAnimation() {
        if (!isAttachedToWindow || !visibleToUser || visibility != VISIBLE || !isShown) {
            stopAnimation()
        } else if (animator == null && (Build.VERSION.SDK_INT < 26 || ValueAnimator.areAnimatorsEnabled())) {
            animator = ValueAnimator.ofFloat(0f, 1f).apply {
                duration = 1400
                repeatCount = ValueAnimator.INFINITE
                interpolator = LinearInterpolator()
                addUpdateListener { phase = it.animatedValue as Float; invalidate() }
                start()
            }
        }
    }

    private fun stopAnimation() {
        animator?.apply { cancel(); removeAllUpdateListeners() }
        animator = null
    }

    override fun onSizeChanged(w: Int, h: Int, oldw: Int, oldh: Int) {
        super.onSizeChanged(w, h, oldw, oldh)
        val inset = 2f * density
        fillClip.reset()
        fillClip.addRoundRect(inset, inset, w - inset, h - inset, h / 2f - inset, h / 2f - inset, Path.Direction.CW)
        fillShader = if (w > 0) LinearGradient(0f, 0f, w.toFloat(), 0f,
            0xffffbd42.toInt(), 0xffff8126.toInt(), Shader.TileMode.CLAMP) else null
    }

    override fun onDraw(canvas: Canvas) {
        super.onDraw(canvas)
        val inset = 2f * density
        val radius = height / 2f
        rect.set(inset / 2, inset / 2, width - inset / 2, height - inset / 2)
        paint.shader = null; paint.style = Paint.Style.FILL; paint.color = 0xff263122.toInt()
        canvas.drawRoundRect(rect, radius, radius, paint)
        paint.style = Paint.Style.STROKE; paint.strokeWidth = inset; paint.color = 0xffd7d66b.toInt()
        canvas.drawRoundRect(rect, radius, radius, paint)
        paint.style = Paint.Style.FILL
        rect.set(inset, inset, width - inset, height - inset)
        val save = canvas.save()
        canvas.clipPath(fillClip)
        val available = rect.width()
        val start = fraction?.let { rect.left } ?: (rect.left + phase * available * 1.35f - available * 0.35f)
        val end = fraction?.let { rect.left + it * available } ?: (start + available * 0.35f)
        paint.shader = fillShader
        canvas.drawRect(start, rect.top, end, rect.bottom, paint)
        canvas.clipRect(start, rect.top, end, rect.bottom)
        paint.shader = null; paint.color = 0x3dffffff
        val step = 28f * density
        var x = -height + phase * step
        stripes.reset()
        while (x < width + height) {
            stripes.moveTo(x, rect.bottom); stripes.lineTo(x + height, rect.top)
            stripes.lineTo(x + height + step / 2, rect.top); stripes.lineTo(x + step / 2, rect.bottom)
            stripes.close(); x += step
        }
        canvas.drawPath(stripes, paint)
        canvas.restoreToCount(save)
        paint.color = 0xffffffff.toInt(); paint.textAlign = Paint.Align.CENTER
        paint.textSize = TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_SP, 14f, resources.displayMetrics)
        paint.typeface = Typeface.DEFAULT_BOLD
        val metrics = paint.fontMetrics
        canvas.drawText(caption, width / 2f, height / 2f - (metrics.ascent + metrics.descent) / 2f, paint)
    }
}
