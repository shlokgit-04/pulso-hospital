package com.pulso.hospital.ui

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.pulso.hospital.ui.theme.PulsoBorder
import com.pulso.hospital.ui.theme.PulsoCanvas
import com.pulso.hospital.ui.theme.PulsoInkMuted
import com.pulso.hospital.ui.theme.PulsoRed
import com.pulso.hospital.ui.theme.PulsoSurface

@Composable
fun PulsoLogoMark(size: Dp = 40.dp) {
    Box(
        modifier = Modifier
            .size(size)
            .clip(RoundedCornerShape(size * 0.26f))
            .background(PulsoRed),
        contentAlignment = Alignment.Center
    ) {
        Canvas(modifier = Modifier.size(size * 0.72f)) {
            val w = this.size.width
            val h = this.size.height
            val p = Path().apply {
                moveTo(w * 0.05f, h * 0.54f)
                lineTo(w * 0.25f, h * 0.54f)
                lineTo(w * 0.37f, h * 0.22f)
                lineTo(w * 0.50f, h * 0.80f)
                lineTo(w * 0.65f, h * 0.40f)
                lineTo(w * 0.76f, h * 0.54f)
                lineTo(w * 0.95f, h * 0.54f)
            }
            drawPath(
                path = p,
                color = Color.White,
                style = Stroke(width = w * 0.10f, cap = StrokeCap.Round, join = StrokeJoin.Round)
            )
        }
    }
}

@Composable
fun StatusDot(color: Color, size: Dp = 8.dp) {
    Box(
        modifier = Modifier
            .size(size)
            .clip(CircleShape)
            .background(color)
    )
}

@Composable
fun PulseWaveformChart(
    samples: List<Float>,
    active: Boolean,
    modifier: Modifier = Modifier,
    height: Dp = 180.dp
) {
    Column(
        modifier = modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(14.dp))
            .border(1.dp, PulsoBorder, RoundedCornerShape(14.dp))
            .background(PulsoSurface)
    ) {
        Canvas(
            modifier = Modifier
                .fillMaxWidth()
                .height(height)
        ) {
            val w = size.width
            val h = size.height
            val gridColor = Color(0xFFF3F4F6)
            for (c in 1..7) {
                val x = w * c / 8f
                drawLine(gridColor, Offset(x, 0f), Offset(x, h), strokeWidth = 1.5f)
            }
            for (r in 1..3) {
                val y = h * r / 4f
                drawLine(gridColor, Offset(0f, y), Offset(w, y), strokeWidth = 1.5f)
            }
            drawLine(Color(0xFFFEE2E2), Offset(0f, h / 2f), Offset(w, h / 2f), strokeWidth = 2f)

            if (samples.size >= 2) {
                val padY = 20f
                val usable = h - padY * 2f
                val path = Path()
                samples.forEachIndexed { idx, raw ->
                    val v = raw.coerceIn(-1f, 1f)
                    val x = (idx.toFloat() / (samples.size - 1).coerceAtLeast(1)) * w
                    val y = h / 2f - v * usable / 2f
                    if (idx == 0) path.moveTo(x, y) else path.lineTo(x, y)
                }
                val fill = Path().apply {
                    addPath(path)
                    lineTo(w, h)
                    lineTo(0f, h)
                    close()
                }
                drawPath(fill, color = PulsoRed.copy(alpha = 0.07f))
                drawPath(
                    path = path,
                    color = if (active) PulsoRed else Color(0xFFEF4444),
                    style = Stroke(width = 4.5f, cap = StrokeCap.Round, join = StrokeJoin.Round)
                )
                val lastV = samples.last().coerceIn(-1f, 1f)
                drawCircle(
                    color = PulsoRed,
                    radius = 7f,
                    center = Offset(w - 8f, h / 2f - lastV * usable / 2f)
                )
            }
        }
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .background(PulsoCanvas)
                .padding(horizontal = 12.dp, vertical = 6.dp),
            horizontalArrangement = Arrangement.SpaceBetween
        ) {
            listOf("-8s", "-6s", "-4s", "-2s").forEach {
                Text(it, fontSize = 11.sp, color = PulsoInkMuted, fontFamily = FontFamily.Monospace)
            }
            Text(
                if (active) "LIVE" else "WAIT",
                fontSize = 11.sp,
                fontWeight = FontWeight.SemiBold,
                color = PulsoRed,
                fontFamily = FontFamily.Monospace
            )
        }
    }
}
