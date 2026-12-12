package com.themedo.st.tv

import androidx.compose.animation.core.CubicBezierEasing
import androidx.compose.animation.core.Easing
import androidx.compose.animation.core.FastOutSlowInEasing
import androidx.compose.animation.core.LinearEasing
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.runtime.withFrameMillis
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.PathMeasure
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.drawscope.clipPath
import androidx.compose.ui.graphics.drawscope.withTransform
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.lerp
import androidx.compose.ui.graphics.vector.addPathNodes
import androidx.compose.ui.graphics.vector.toPath
import androidx.compose.ui.res.colorResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp

/** How the TV greets you: the Seam mark, large in the middle of the screen, for about three seconds. */
enum class IntroStyle(val label: String, val description: String, val motionMs: Int) {
    Join("Join", "The two halves glide together, then a light switches the mark on", 1850),
    Trace("Trace", "A pen draws the outline, then the mark fills in", 2000),
    Backlight("Backlight", "Light behind the mark shines through the seam, then the mark lights up", 2100),
    Off("Off", "Straight to the home screen", 0);

    /** When the mark starts to fade, and when the home screen is fully shown. */
    val fadeAtMs: Int get() = motionMs + HOLD_MS
    val totalMs: Int get() = if (this == Off) 0 else fadeAtMs + FADE_MS

    companion object {
        const val HOLD_MS = 400
        const val FADE_MS = 500
    }
}

/** Height of the mark: 240 of the TV's 540dp. */
private val MarkSize = 240.dp

/** The mark's two forms, in its 256-unit square, as brand/st-seam.svg draws them. */
private class Seam(left: String, right: String) {
    val left: Path = addPathNodes(left).toPath()
    val right: Path = addPathNodes(right).toPath()
    val both = Path().apply { addPath(this@Seam.left); addPath(this@Seam.right) }
    val outlines = listOf(this.left, this.right).map { path -> PathMeasure().apply { setPath(path, false) } }
}

/**
 * Plays [style] once over the screen beneath it, then calls [onDone]. [skipped] jumps to the fade.
 * [frozenAt] holds one moment instead, in milliseconds, so the animation can be recorded frame by frame.
 */
@Composable
fun Intro(style: IntroStyle, skipped: Boolean, onDone: () -> Unit, frozenAt: Int? = null) {
    val leftData = stringResource(R.string.seam_path_left)
    val rightData = stringResource(R.string.seam_path_right)
    val seam = remember(leftData, rightData) { Seam(leftData, rightData) }
    val ivory = colorResource(R.color.seam_ivory)
    val skip by rememberUpdatedState(skipped)
    var time by remember(style) { mutableIntStateOf(frozenAt ?: 0) }

    LaunchedEffect(style, frozenAt) {
        if (frozenAt != null) {
            time = frozenAt
            return@LaunchedEffect
        }
        val start = withFrameMillis { it }
        var offset = 0
        while (time < style.totalMs) {
            val elapsed = (withFrameMillis { it } - start).toInt()
            if (skip && elapsed + offset < style.fadeAtMs) offset = style.fadeAtMs - elapsed
            time = elapsed + offset
        }
        onDone()
    }

    Canvas(
        Modifier
            .fillMaxSize()
            .graphicsLayer { alpha = 1f - phase(time.toFloat(), style.fadeAtMs.toFloat(), style.totalMs.toFloat(), FastOutSlowInEasing) },
    ) {
        drawRect(Background)
        val t = time.toFloat()
        // The finished mark grows a little as it fades into the home screen.
        val exit = 1f + 0.04f * phase(t, style.fadeAtMs.toFloat(), style.totalMs.toFloat(), FastOutSlowInEasing)
        val unit = MarkSize.toPx() / 256f * exit
        withTransform({
            translate(center.x - 128f * unit, center.y - 128f * unit)
            scale(unit, unit, pivot = Offset.Zero)
        }) {
            when (style) {
                IntroStyle.Join -> join(seam, ivory, t)
                IntroStyle.Trace -> trace(seam, ivory, t)
                IntroStyle.Backlight -> backlight(seam, ivory, t)
                IntroStyle.Off -> Unit
            }
        }
    }
}

private val Glide = CubicBezierEasing(0.33f, 1f, 0.68f, 1f)
private val Settle = CubicBezierEasing(0.2f, 0f, 0f, 1f)
private val Pen = CubicBezierEasing(0.45f, 0f, 0.25f, 1f)
private val MarkCentre = Offset(128f, 128f)

/** How far [t] is from [start] to [end], from 0 to 1, shaped by [easing]. */
private fun phase(t: Float, start: Float, end: Float, easing: Easing = LinearEasing): Float =
    easing.transform(((t - start) / (end - start)).coerceIn(0f, 1f))

/** Scales the drawing about the mark's centre. */
private inline fun DrawScope.around(scale: Float, block: DrawScope.() -> Unit) =
    withTransform({ scale(scale, scale, pivot = MarkCentre) }, block)

/** Join: the forms arrive apart and turned, glide together dimmed, then a light sweeps across and switches them on. */
private fun DrawScope.join(seam: Seam, ivory: Color, t: Float) {
    val apart = 1f - phase(t, 0f, 1300f, Glide)
    val shown = phase(t, 0f, 400f)
    val dim = ivory.copy(alpha = 0.42f * shown)
    around(0.9f + 0.1f * phase(t, 0f, 1400f, Glide)) {
        withTransform({
            translate(-46f * apart, -30f * apart)
            rotate(-7f * apart, pivot = MarkCentre)
        }) { drawPath(seam.left, dim) }
        withTransform({
            translate(46f * apart, 30f * apart)
            rotate(-7f * apart, pivot = MarkCentre)
        }) { drawPath(seam.right, dim) }

        // The light runs along the diagonal: lit behind it, a bright edge, untouched ahead of it.
        val sweep = phase(t, 1100f, 1850f, FastOutSlowInEasing)
        if (sweep >= 1f) {
            drawPath(seam.both, ivory)
        } else if (sweep > 0f) {
            val edge = -50f + 360f * sweep
            clipPath(seam.both) {
                drawRect(
                    Brush.linearGradient(
                        0f to ivory,
                        0.62f to Color.White,
                        1f to Color.Transparent,
                        start = Offset(edge - 70f, edge - 70f),
                        end = Offset(edge + 24f, edge + 24f),
                    ),
                )
            }
        }
    }
}

/** Trace: a mint pen point draws both outlines at once, then the mark fills in and the line melts into it. */
private fun DrawScope.trace(seam: Seam, ivory: Color, t: Float) {
    val drawn = phase(t, 0f, 1350f, Pen)
    val fill = phase(t, 1050f, 1750f, Settle)
    val line = 1f - phase(t, 1600f, 2000f)
    val pen = 1f - phase(t, 1250f, 1420f)
    around(0.97f + 0.03f * fill) {
        if (fill > 0f) drawPath(seam.both, ivory.copy(alpha = fill))
        for (outline in seam.outlines) {
            val reached = outline.length * drawn
            if (line > 0f && reached > 0f) {
                val segment = Path()
                outline.getSegment(0f, reached, segment, true)
                drawPath(segment, ivory.copy(alpha = line), style = Stroke(2.8f, cap = StrokeCap.Round, join = StrokeJoin.Round))
            }
            if (pen > 0f && drawn > 0f) {
                val point = outline.getPosition(reached)
                drawCircle(Accent.copy(alpha = 0.22f * pen), 11f, point)
                drawCircle(Accent.copy(alpha = pen), 4.4f, point)
            }
        }
    }
}

/** Backlight: a mint light rises behind the dark mark and shines through the seam, then the mark lights up. */
private fun DrawScope.backlight(seam: Seam, ivory: Color, t: Float) {
    val rise = phase(t, 0f, 1000f, Settle)
    val glow = rise * (1f - phase(t, 1200f, 2100f, FastOutSlowInEasing))
    val lit = phase(t, 800f, 1600f, FastOutSlowInEasing)
    if (glow > 0f) {
        drawCircle(
            Brush.radialGradient(
                0f to Accent.copy(alpha = 0.95f * glow),
                0.35f to Accent.copy(alpha = 0.55f * glow),
                0.7f to Accent.copy(alpha = 0.14f * glow),
                1f to Color.Transparent,
                center = MarkCentre,
                radius = 110f + 70f * rise,
            ),
            radius = 110f + 70f * rise,
            center = MarkCentre,
        )
    }
    around(0.96f + 0.04f * phase(t, 0f, 2100f, Settle)) {
        drawPath(seam.both, lerp(Background, ivory, lit))
    }
}
