package com.pulso.hospital.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.FavoriteBorder
import androidx.compose.material.icons.outlined.MonitorHeart
import androidx.compose.material.icons.outlined.Mood
import androidx.compose.material.icons.outlined.PersonOutline
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.pulso.hospital.BuildConfig
import com.pulso.hospital.data.AppUpdateInfo
import com.pulso.hospital.data.LiveMonitoringUiState
import com.pulso.hospital.data.PatientProfile
import com.pulso.hospital.ui.theme.PulsoBorder
import com.pulso.hospital.ui.theme.PulsoCanvas
import com.pulso.hospital.ui.theme.PulsoGood
import com.pulso.hospital.ui.theme.PulsoInk
import com.pulso.hospital.ui.theme.PulsoInkMuted
import com.pulso.hospital.ui.theme.PulsoInkSecondary
import com.pulso.hospital.ui.theme.PulsoRed
import com.pulso.hospital.ui.theme.PulsoRedBorder
import com.pulso.hospital.ui.theme.PulsoRedDark
import com.pulso.hospital.ui.theme.PulsoRedSoft
import com.pulso.hospital.ui.theme.PulsoSurface

@Composable
fun HomeScreen(
    patient: PatientProfile,
    liveState: LiveMonitoringUiState,
    cameraPermGranted: Boolean,
    batteryOptimized: Boolean,
    backgroundRestricted: Boolean,
    oemKeepAliveHint: String,
    availableUpdate: AppUpdateInfo?,
    updateProgress: Int?,
    onInstallUpdate: () -> Unit,
    onCheckUpdates: () -> Unit,
    onRequestCameraReady: () -> Unit,
    onRequestBatteryExempt: () -> Unit,
    onOpenOemKeepAlive: () -> Unit,
    onOpenHeartbeat: () -> Unit,
    onOpenBp: () -> Unit,
    onOpenMood: () -> Unit,
    onRevokeMonitoring: () -> Unit,
    onSignOut: () -> Unit
) {
    var showAccount by remember { mutableStateOf(false) }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .background(PulsoCanvas)
    ) {
        // Minimal clinical top bar
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .background(PulsoSurface)
                .border(width = 1.dp, color = PulsoBorder)
                .padding(horizontal = 24.dp, vertical = 14.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.SpaceBetween
        ) {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                PulsoLogoMark(38.dp)
                Column {
                    Text("Pulso", fontSize = 18.sp, fontWeight = FontWeight.SemiBold, color = PulsoInk)
                    Text("${patient.fullName} · ${patient.age}y", fontSize = 12.sp, color = PulsoInkSecondary)
                }
            }
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    Row(
                        modifier = Modifier
                            .clip(RoundedCornerShape(999.dp))
                            .background(PulsoCanvas)
                            .border(1.dp, PulsoBorder, RoundedCornerShape(999.dp))
                            .padding(horizontal = 10.dp, vertical = 6.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(6.dp)
                    ) {
                        StatusDot(color = if (liveState.cameraStreaming) PulsoRed else Color(0xFF9CA3AF))
                        Text(
                            if (liveState.cameraStreaming) "Cam ${liveState.activeCamera.uppercase()}" else "Cam OFF",
                            fontSize = 11.sp,
                            color = PulsoInkSecondary
                        )
                    }
                    Row(
                        modifier = Modifier
                            .clip(RoundedCornerShape(999.dp))
                            .background(PulsoCanvas)
                            .border(1.dp, PulsoBorder, RoundedCornerShape(999.dp))
                            .padding(horizontal = 12.dp, vertical = 6.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(6.dp)
                    ) {
                        StatusDot(color = if (liveState.wsConnected) PulsoGood else Color(0xFF9CA3AF))
                        Text(
                            if (liveState.wsConnected) "Connected" else "Connecting",
                            fontSize = 12.sp,
                            color = PulsoInkSecondary
                        )
                    }
                    IconButton(onClick = { showAccount = true }) {
                        Icon(Icons.Outlined.PersonOutline, contentDescription = "Account and privacy", tint = PulsoInkSecondary)
                    }
                }
        }

        Column(
            modifier = Modifier
                .fillMaxSize()
                .verticalScroll(rememberScrollState())
                .padding(28.dp),
            horizontalAlignment = Alignment.CenterHorizontally
        ) {
            Column(modifier = Modifier.widthIn(max = 920.dp).fillMaxWidth()) {
                if (availableUpdate != null) {
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(bottom = 16.dp)
                            .clip(RoundedCornerShape(14.dp))
                            .background(PulsoRedSoft)
                            .border(1.dp, PulsoRedBorder, RoundedCornerShape(14.dp))
                            .padding(horizontal = 16.dp, vertical = 12.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.SpaceBetween
                    ) {
                        Column(modifier = Modifier.weight(1f)) {
                            Text(
                                "Update available: v${availableUpdate.versionName}",
                                fontSize = 14.sp,
                                fontWeight = FontWeight.Medium,
                                color = PulsoRedDark
                            )
                            Text(
                                if (updateProgress != null) "Downloading update ($updateProgress%)..."
                                else if (liveState.readyUpdateVersion == availableUpdate.versionName) "Downloaded and verified — tap Update for 1-tap install."
                                else "Your account and settings stay intact during update.",
                                fontSize = 12.sp,
                                color = PulsoInkSecondary
                            )
                        }
                        TextButton(enabled = updateProgress == null, onClick = onInstallUpdate) {
                            Text(if (updateProgress != null) "$updateProgress%" else "Update", color = PulsoRed, fontWeight = FontWeight.SemiBold)
                        }
                    }
                }
                if (!cameraPermGranted) {
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(bottom = 12.dp)
                            .clip(RoundedCornerShape(14.dp))
                            .background(PulsoRedSoft)
                            .border(1.dp, PulsoRedBorder, RoundedCornerShape(14.dp))
                            .padding(horizontal = 16.dp, vertical = 12.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.SpaceBetween
                    ) {
                        Column(modifier = Modifier.weight(1f)) {
                            Text("Enable camera access for doctor console", fontSize = 13.sp, fontWeight = FontWeight.Medium, color = PulsoRedDark)
                            Text("Camera hardware stays OFF (no green dot or RAM use) until your doctor turns it ON.", fontSize = 12.sp, color = PulsoInkSecondary)
                        }
                        TextButton(onClick = onRequestCameraReady) {
                            Text("Allow", color = PulsoRed, fontWeight = FontWeight.SemiBold)
                        }
                    }
                } else {
                    Column(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(bottom = 12.dp)
                            .clip(RoundedCornerShape(14.dp))
                            .background(if (batteryOptimized || backgroundRestricted) PulsoRedSoft else PulsoSurface)
                            .border(1.dp, if (batteryOptimized || backgroundRestricted) PulsoRedBorder else PulsoBorder, RoundedCornerShape(14.dp))
                            .padding(horizontal = 16.dp, vertical = 10.dp),
                        verticalArrangement = Arrangement.spacedBy(6.dp)
                    ) {
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.SpaceBetween
                        ) {
                            Column(modifier = Modifier.weight(1f)) {
                                Text(
                                    if (batteryOptimized || backgroundRestricted) "Keep Pulso online while using Hospital App"
                                    else "Background keepalive tips for this tablet",
                                    fontSize = 13.sp,
                                    fontWeight = FontWeight.Medium,
                                    color = if (batteryOptimized || backgroundRestricted) PulsoRedDark else PulsoInk
                                )
                                Text(oemKeepAliveHint, fontSize = 12.sp, color = PulsoInkSecondary)
                            }
                            Row(horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                                if (batteryOptimized) {
                                    TextButton(onClick = onRequestBatteryExempt) {
                                        Text("Battery", color = PulsoRed, fontWeight = FontWeight.SemiBold)
                                    }
                                }
                                TextButton(onClick = onOpenOemKeepAlive) {
                                    Text("Settings", color = PulsoRed, fontWeight = FontWeight.SemiBold)
                                }
                            }
                        }
                    }
                }
                Text("Select a measurement", fontSize = 24.sp, fontWeight = FontWeight.Medium, color = PulsoInk)
                Text(
                    "Each test starts automatically with your tablet camera.",
                    fontSize = 14.sp,
                    color = PulsoInkSecondary,
                    modifier = Modifier.padding(top = 4.dp, bottom = 24.dp)
                )

                // Large, unmistakable primary tile: HEARTBEAT DETECTION
                FeatureCard(
                    title = "HEARTBEAT DETECTION",
                    subtitle = "Rear camera and flashlight optical PPG with live waveform and doctor sync.",
                    badge = if (liveState.bpm != null) "${Math.round(liveState.bpm)} BPM" else "Primary",
                    icon = Icons.Outlined.FavoriteBorder,
                    primary = true,
                    onClick = onOpenHeartbeat
                )

                Spacer(Modifier.height(16.dp))

                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.spacedBy(16.dp)
                ) {
                    FeatureCard(
                        title = "BLOOD PRESSURE",
                        subtitle = "Experimental optical trend plus cuff reading entry.",
                        badge = liveState.latestBp?.let { "${it.systolic}/${it.diastolic}" } ?: "Experimental",
                        icon = Icons.Outlined.MonitorHeart,
                        primary = false,
                        modifier = Modifier.weight(1f),
                        onClick = onOpenBp
                    )
                    FeatureCard(
                        title = "MOOD DETECTION",
                        subtitle = "Front camera on-device expression screening (experimental).",
                        badge = liveState.latestMood?.category?.label?.replace(" expression", "") ?: if (patient.isMinor) "Consent" else "Front cam",
                        icon = Icons.Outlined.Mood,
                        primary = false,
                        modifier = Modifier.weight(1f),
                        onClick = onOpenMood
                    )
                }

                Spacer(Modifier.height(22.dp))
                Text(
                    "Camera hardware remains completely OFF (green camera indicator off, zero camera RAM) unless a test runs or your doctor switches it ON. Flashlight torch turns OFF automatically when you leave the app. Use Home or Recents Lock (avoid force-swiping Pulso) while opening the official hospital app so monitoring stays online.",
                    fontSize = 12.sp,
                    color = PulsoInkMuted,
                    lineHeight = 18.sp
                )
            }
        }
    }

    if (showAccount) {
        AlertDialog(
            onDismissRequest = { showAccount = false },
            title = { Text("Account & privacy") },
            text = {
                Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                    Text("${patient.fullName} (@${patient.username})", fontWeight = FontWeight.Medium, color = PulsoInk)
                    Text("Age: ${patient.age} · Gender: ${patient.gender.replace("_", " ")}", fontSize = 13.sp, color = PulsoInkSecondary)
                    Spacer(Modifier.height(6.dp))
                    Text(
                        "App v${BuildConfig.VERSION_NAME} · Rear ${if (liveState.capabilities.hasRearCamera) "yes" else "no"} · Front ${if (liveState.capabilities.hasFrontCamera) "yes" else "no"} · Flash ${if (liveState.capabilities.hasTorch) "yes" else "no"} · Concurrent ${if (liveState.capabilities.concurrentCameras) "yes" else "no"}",
                        fontSize = 12.sp,
                        fontFamily = FontFamily.Monospace,
                        color = PulsoInkMuted
                    )
                    TextButton(onClick = { showAccount = false; onCheckUpdates() }) {
                        Text("Check for updates", color = PulsoRed)
                    }
                }
            },
            confirmButton = {
                TextButton(onClick = { showAccount = false; onRevokeMonitoring() }) {
                    Text("Revoke monitoring", color = PulsoRedDark)
                }
            },
            dismissButton = {
                Row {
                    TextButton(onClick = { showAccount = false; onSignOut() }) { Text("Sign out") }
                    TextButton(onClick = { showAccount = false }) { Text("Close") }
                }
            }
        )
    }
}

@Composable
private fun FeatureCard(
    title: String,
    subtitle: String,
    badge: String,
    icon: ImageVector,
    primary: Boolean,
    modifier: Modifier = Modifier,
    onClick: () -> Unit
) {
    val bg = if (primary) PulsoRed else PulsoSurface
    val border = if (primary) PulsoRed else PulsoBorder
    val fg = if (primary) Color.White else PulsoInk
    val sub = if (primary) Color.White.copy(alpha = 0.88f) else PulsoInkSecondary
    val badgeBg = if (primary) Color.White.copy(alpha = 0.18f) else PulsoRedSoft
    val badgeFg = if (primary) Color.White else PulsoRedDark

    Column(
        modifier = modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(20.dp))
            .background(bg)
            .border(1.dp, border, RoundedCornerShape(20.dp))
            .clickable(onClick = onClick)
            .padding(if (primary) 28.dp else 22.dp)
    ) {
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically
        ) {
            Box(
                modifier = Modifier
                    .size(48.dp)
                    .clip(RoundedCornerShape(14.dp))
                    .background(if (primary) Color.White.copy(alpha = 0.18f) else PulsoRedSoft)
                    .border(1.dp, if (primary) Color.Transparent else PulsoRedBorder, RoundedCornerShape(14.dp)),
                contentAlignment = Alignment.Center
            ) {
                Icon(icon, contentDescription = null, tint = if (primary) Color.White else PulsoRed, modifier = Modifier.size(26.dp))
            }
            Text(
                text = badge,
                fontSize = 12.sp,
                fontFamily = FontFamily.Monospace,
                fontWeight = FontWeight.Medium,
                color = badgeFg,
                modifier = Modifier
                    .clip(RoundedCornerShape(999.dp))
                    .background(badgeBg)
                    .padding(horizontal = 12.dp, vertical = 5.dp)
            )
        }
        Spacer(Modifier.height(18.dp))
        Text(title, fontSize = if (primary) 22.sp else 17.sp, fontWeight = FontWeight.SemiBold, color = fg, letterSpacing = 0.2.sp)
        Spacer(Modifier.height(6.dp))
        Text(subtitle, fontSize = 14.sp, color = sub, lineHeight = 20.sp)
    }
}
