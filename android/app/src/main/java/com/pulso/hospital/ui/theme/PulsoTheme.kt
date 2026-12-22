package com.pulso.hospital.ui.theme

import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.ui.graphics.Color

// Original Pulso Red & White clinical palette (matched to src/styles/tokens.css)
val PulsoRed = Color(0xFFDC2626)
val PulsoRedDark = Color(0xFFB91C1C)
val PulsoRedSoft = Color(0xFFFEF2F2)
val PulsoRedBorder = Color(0xFFFECACA)
val PulsoCanvas = Color(0xFFF9FAFB)
val PulsoSurface = Color(0xFFFFFFFF)
val PulsoBorder = Color(0xFFE5E7EB)
val PulsoInk = Color(0xFF111827)
val PulsoInkSecondary = Color(0xFF4B5563)
val PulsoInkMuted = Color(0xFF6B7280)
val PulsoGood = Color(0xFF15803D)
val PulsoGoodBg = Color(0xFFF0FDF4)
val PulsoWarn = Color(0xFFB45309)
val PulsoWarnBg = Color(0xFFFFFBEB)
val PulsoWarnBorder = Color(0xFFFDE68A)

private val PulsoLightColors = lightColorScheme(
    primary = PulsoRed,
    onPrimary = Color.White,
    primaryContainer = PulsoRedSoft,
    onPrimaryContainer = PulsoRedDark,
    secondary = PulsoInk,
    onSecondary = Color.White,
    background = PulsoCanvas,
    onBackground = PulsoInk,
    surface = PulsoSurface,
    onSurface = PulsoInk,
    surfaceVariant = Color(0xFFF3F4F6),
    onSurfaceVariant = PulsoInkSecondary,
    outline = PulsoBorder,
    error = PulsoRedDark,
    onError = Color.White
)

@Composable
fun PulsoTheme(content: @Composable () -> Unit) {
    MaterialTheme(
        colorScheme = PulsoLightColors,
        content = content
    )
}
