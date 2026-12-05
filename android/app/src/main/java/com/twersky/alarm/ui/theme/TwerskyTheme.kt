package com.twersky.alarm.ui.theme

import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Shapes
import androidx.compose.material3.Typography
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.Font
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.twersky.alarm.R

@Immutable
data class TwerskySemanticColors(
    val borderHairline: Color,
    val armed: Color,
    val armedContainer: Color,
    val onArmedContainer: Color,
    val warning: Color,
    val warningContainer: Color,
    val onWarningContainer: Color,
    val alarmSurface: Color,
    val alarmSurfaceDeep: Color,
    val onAlarmSurface: Color
)

val LocalTwerskyColors = staticCompositionLocalOf {
    TwerskySemanticColors(
        borderHairline = Color(0xFFD6D2C8),
        armed = Color(0xFF15803D),
        armedContainer = Color(0xFFDCFCE7),
        onArmedContainer = Color(0xFF052E16),
        warning = Color(0xFFB45309),
        warningContainer = Color(0xFFFEF3C7),
        onWarningContainer = Color(0xFF451A03),
        alarmSurface = Color(0xFF991B1B),
        alarmSurfaceDeep = Color(0xFF5C0E0E),
        onAlarmSurface = Color(0xFFFFFFFF)
    )
}

private val LightColorScheme = lightColorScheme(
    primary = Color(0xFF15803D),
    onPrimary = Color(0xFFFFFFFF),
    primaryContainer = Color(0xFFDCFCE7),
    onPrimaryContainer = Color(0xFF052E16),
    secondary = Color(0xFF2F5E41),
    onSecondary = Color(0xFFFFFFFF),
    secondaryContainer = Color(0xFFE3F2E7),
    onSecondaryContainer = Color(0xFF0E2918),
    background = Color(0xFFF5F3EE),
    onBackground = Color(0xFF171A18),
    surface = Color(0xFFFCFBF8),
    onSurface = Color(0xFF171A18),
    surfaceVariant = Color(0xFFEBE8E0),
    onSurfaceVariant = Color(0xFF4E5550),
    outline = Color(0xFFD6D2C8),
    outlineVariant = Color(0xFFE4E0D7),
    error = Color(0xFFB91C1C),
    onError = Color(0xFFFFFFFF),
    errorContainer = Color(0xFFFEE2E2),
    onErrorContainer = Color(0xFF450A0A)
)

private val DarkColorScheme = darkColorScheme(
    primary = Color(0xFF4ADE80),
    onPrimary = Color(0xFF052E16),
    primaryContainer = Color(0xFF14532D),
    onPrimaryContainer = Color(0xFFBBF7D0),
    secondary = Color(0xFF86EFAC),
    onSecondary = Color(0xFF052E16),
    secondaryContainer = Color(0xFF1B3524),
    onSecondaryContainer = Color(0xFFD1FAE5),
    background = Color(0xFF101311),
    onBackground = Color(0xFFF2F4F1),
    surface = Color(0xFF181C19),
    onSurface = Color(0xFFF2F4F1),
    surfaceVariant = Color(0xFF222723),
    onSurfaceVariant = Color(0xFFA3ACA5),
    outline = Color(0xFF2B312D),
    outlineVariant = Color(0xFF222723),
    error = Color(0xFFF87171),
    onError = Color(0xFF450A0A),
    errorContainer = Color(0xFF7F1D1D),
    onErrorContainer = Color(0xFFFEE2E2)
)

private val LightSemanticColors = TwerskySemanticColors(
    borderHairline = Color(0xFFD6D2C8),
    armed = Color(0xFF15803D),
    armedContainer = Color(0xFFDCFCE7),
    onArmedContainer = Color(0xFF052E16),
    warning = Color(0xFFB45309),
    warningContainer = Color(0xFFFEF3C7),
    onWarningContainer = Color(0xFF451A03),
    alarmSurface = Color(0xFF991B1B),
    alarmSurfaceDeep = Color(0xFF5C0E0E),
    onAlarmSurface = Color(0xFFFFFFFF)
)

private val DarkSemanticColors = TwerskySemanticColors(
    borderHairline = Color(0xFF2B312D),
    armed = Color(0xFF4ADE80),
    armedContainer = Color(0xFF14532D),
    onArmedContainer = Color(0xFFBBF7D0),
    warning = Color(0xFFFBBF24),
    warningContainer = Color(0xFF451A03),
    onWarningContainer = Color(0xFFFEF3C7),
    alarmSurface = Color(0xFF991B1B),
    alarmSurfaceDeep = Color(0xFF4C0B0B),
    onAlarmSurface = Color(0xFFFFFFFF)
)

val GoogleSansFontFamily = FontFamily(
    Font(R.font.google_sans_regular, FontWeight.Normal),
    Font(R.font.google_sans_medium, FontWeight.Medium),
    Font(R.font.google_sans_semibold, FontWeight.SemiBold),
    Font(R.font.google_sans_bold, FontWeight.Bold)
)

private val TwerskyTypography = Typography(
    displaySmall = TextStyle(
        fontFamily = GoogleSansFontFamily,
        fontWeight = FontWeight.Bold,
        fontSize = 34.sp,
        lineHeight = 40.sp,
        letterSpacing = (-0.5).sp
    ),
    headlineSmall = TextStyle(
        fontFamily = GoogleSansFontFamily,
        fontWeight = FontWeight.Bold,
        fontSize = 22.sp,
        lineHeight = 28.sp,
        letterSpacing = (-0.25).sp
    ),
    titleMedium = TextStyle(
        fontFamily = GoogleSansFontFamily,
        fontWeight = FontWeight.SemiBold,
        fontSize = 16.sp,
        lineHeight = 22.sp,
        fontFeatureSettings = "tnum"
    ),
    bodyMedium = TextStyle(
        fontFamily = GoogleSansFontFamily,
        fontWeight = FontWeight.Normal,
        fontSize = 14.sp,
        lineHeight = 20.sp
    ),
    bodySmall = TextStyle(
        fontFamily = GoogleSansFontFamily,
        fontWeight = FontWeight.Normal,
        fontSize = 12.sp,
        lineHeight = 17.sp
    ),
    labelLarge = TextStyle(
        fontFamily = GoogleSansFontFamily,
        fontWeight = FontWeight.SemiBold,
        fontSize = 14.sp,
        lineHeight = 20.sp,
        fontFeatureSettings = "tnum"
    )
)

private val TwerskyShapes = Shapes(
    small = RoundedCornerShape(8.dp),
    medium = RoundedCornerShape(12.dp),
    large = RoundedCornerShape(16.dp)
)

@Composable
fun TwerskyTheme(
    darkTheme: Boolean = isSystemInDarkTheme(),
    content: @Composable () -> Unit
) {
    val colorScheme = if (darkTheme) DarkColorScheme else LightColorScheme
    val semanticColors = if (darkTheme) DarkSemanticColors else LightSemanticColors

    CompositionLocalProvider(LocalTwerskyColors provides semanticColors) {
        MaterialTheme(
            colorScheme = colorScheme,
            typography = TwerskyTypography,
            shapes = TwerskyShapes,
            content = content
        )
    }
}
