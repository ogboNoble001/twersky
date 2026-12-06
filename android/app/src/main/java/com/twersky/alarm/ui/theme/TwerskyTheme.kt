package com.twersky.alarm.ui.theme

import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Shapes
import androidx.compose.material3.Typography
import androidx.compose.material3.darkColorScheme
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
    val oledBlack: Color,
    val glassSurface: Color,
    val glassSurfaceElevated: Color,
    val glassModal: Color,
    val subtleStroke: Color,
    val textSecondary: Color,
    val crimsonAction: Color,
    val onCrimsonAction: Color
)

val LocalTwerskyColors = staticCompositionLocalOf {
    TwerskySemanticColors(
        oledBlack = Color(0xFF000000),
        glassSurface = Color(0x0FFFFFFF),
        glassSurfaceElevated = Color(0x18FFFFFF),
        glassModal = Color(0xFF121214),
        subtleStroke = Color(0x1AFFFFFF),
        textSecondary = Color(0xFF8E8E93),
        crimsonAction = Color(0xFF7F1D1D),
        onCrimsonAction = Color(0xFFFEE2E2)
    )
}

private val OledDarkColorScheme = darkColorScheme(
    primary = Color(0xFFFFFFFF),
    onPrimary = Color(0xFF000000),
    primaryContainer = Color(0x1AFFFFFF),
    onPrimaryContainer = Color(0xFFFFFFFF),
    secondary = Color(0xFFE4E4E7),
    onSecondary = Color(0xFF000000),
    secondaryContainer = Color(0x14FFFFFF),
    onSecondaryContainer = Color(0xFFF4F4F5),
    background = Color(0xFF000000),
    onBackground = Color(0xFFFFFFFF),
    surface = Color(0xFF0A0A0B),
    onSurface = Color(0xFFFFFFFF),
    surfaceVariant = Color(0xFF141416),
    onSurfaceVariant = Color(0xFF8E8E93),
    outline = Color(0x26FFFFFF),
    outlineVariant = Color(0x14FFFFFF),
    error = Color(0xFFEF4444),
    onError = Color(0xFFFFFFFF),
    errorContainer = Color(0xFF450A0A),
    onErrorContainer = Color(0xFFFEE2E2)
)

private val OledSemanticColors = TwerskySemanticColors(
    oledBlack = Color(0xFF000000),
    glassSurface = Color(0x0FFFFFFF),
    glassSurfaceElevated = Color(0x1AFFFFFF),
    glassModal = Color(0xFF121214),
    subtleStroke = Color(0x18FFFFFF),
    textSecondary = Color(0xFF8E8E93),
    crimsonAction = Color(0xFF7F1D1D),
    onCrimsonAction = Color(0xFFFEE2E2)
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
        letterSpacing = (-0.6).sp
    ),
    headlineSmall = TextStyle(
        fontFamily = GoogleSansFontFamily,
        fontWeight = FontWeight.Bold,
        fontSize = 24.sp,
        lineHeight = 30.sp,
        letterSpacing = 0.4.sp
    ),
    titleMedium = TextStyle(
        fontFamily = GoogleSansFontFamily,
        fontWeight = FontWeight.SemiBold,
        fontSize = 16.sp,
        lineHeight = 22.sp,
        letterSpacing = 0.15.sp,
        fontFeatureSettings = "tnum"
    ),
    bodyMedium = TextStyle(
        fontFamily = GoogleSansFontFamily,
        fontWeight = FontWeight.Normal,
        fontSize = 14.sp,
        lineHeight = 20.sp,
        letterSpacing = 0.2.sp
    ),
    bodySmall = TextStyle(
        fontFamily = GoogleSansFontFamily,
        fontWeight = FontWeight.Normal,
        fontSize = 12.sp,
        lineHeight = 17.sp,
        letterSpacing = 0.25.sp
    ),
    labelLarge = TextStyle(
        fontFamily = GoogleSansFontFamily,
        fontWeight = FontWeight.SemiBold,
        fontSize = 14.sp,
        lineHeight = 20.sp,
        letterSpacing = 0.3.sp,
        fontFeatureSettings = "tnum"
    )
)

private val TwerskyShapes = Shapes(
    small = RoundedCornerShape(10.dp),
    medium = RoundedCornerShape(16.dp),
    large = RoundedCornerShape(22.dp)
)

@Composable
fun TwerskyTheme(
    darkTheme: Boolean = true,
    content: @Composable () -> Unit
) {
    CompositionLocalProvider(LocalTwerskyColors provides OledSemanticColors) {
        MaterialTheme(
            colorScheme = OledDarkColorScheme,
            typography = TwerskyTypography,
            shapes = TwerskyShapes,
            content = content
        )
    }
}
