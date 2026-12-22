package com.pulso.hospital.ui

import androidx.camera.view.PreviewView
import androidx.compose.foundation.background
import androidx.compose.foundation.border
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
import androidx.compose.material.icons.automirrored.outlined.ArrowBack
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.viewinterop.AndroidView
import com.pulso.hospital.data.LiveMonitoringUiState
import com.pulso.hospital.ui.theme.PulsoBorder
import com.pulso.hospital.ui.theme.PulsoCanvas
import com.pulso.hospital.ui.theme.PulsoGood
import com.pulso.hospital.ui.theme.PulsoGoodBg
import com.pulso.hospital.ui.theme.PulsoInk
import com.pulso.hospital.ui.theme.PulsoInkMuted
import com.pulso.hospital.ui.theme.PulsoInkSecondary
import com.pulso.hospital.ui.theme.PulsoRed
import com.pulso.hospital.ui.theme.PulsoSurface
import com.pulso.hospital.ui.theme.PulsoWarn
import com.pulso.hospital.ui.theme.PulsoWarnBg
import com.pulso.hospital.ui.theme.PulsoWarnBorder

@Composable
fun HeartbeatScreen(
    liveState: LiveMonitoringUiState,
    onAttachPreview: (PreviewView) -> Unit,
    onStartSelfTest: () -> Unit,
    onStopSelfTest: () -> Unit,
    onBack: () -> Unit
) {
    Column(modifier = Modifier.fillMaxSize().background(PulsoCanvas)) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .background(PulsoSurface)
                .border(1.dp, PulsoBorder)
                .padding(horizontal = 16.dp, vertical = 12.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp)
        ) {
            IconButton(onClick = onBack) {
                Icon(Icons.AutoMirrored.Outlined.ArrowBack, contentDescription = "Back", tint = PulsoInk)
            }
            Column(modifier = Modifier.weight(1f)) {
                Text("Heartbeat detection", fontSize = 18.sp, fontWeight = FontWeight.Medium, color = PulsoInk)
                Text(
                    when {
                        liveState.doctorHeartbeatActive && !liveState.patientSelfTestActive -> "Active for doctor monitoring"
                        liveState.patientSelfTestActive && liveState.doctorCameraActive -> "Self-test + doctor monitoring active"
                        liveState.torchActive -> "Rear camera and flashlight active"
                        else -> "Tap Start for fingertip PPG check"
                    },
                    fontSize = 12.sp,
                    color = PulsoInkSecondary
                )
            }
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(6.dp),
                modifier = Modifier
                    .background(if (liveState.wsConnected) PulsoGoodBg else PulsoCanvas, RoundedCornerShape(999.dp))
                    .border(1.dp, PulsoBorder, RoundedCornerShape(999.dp))
                    .padding(horizontal = 10.dp, vertical = 5.dp)
            ) {
                StatusDot(if (liveState.wsConnected) PulsoGood else PulsoInkMuted)
                Text(if (liveState.wsConnected) "Synced" else "Local", fontSize = 11.sp, color = PulsoInkSecondary)
            }
        }

        Column(
            modifier = Modifier
                .fillMaxSize()
                .verticalScroll(rememberScrollState())
                .padding(24.dp),
            horizontalAlignment = Alignment.CenterHorizontally
        ) {
            Column(modifier = Modifier.widthIn(max = 920.dp).fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(16.dp)) {
                // Big BPM + compact live finger-placement preview side-by-side!
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .background(PulsoSurface, RoundedCornerShape(20.dp))
                        .border(1.dp, PulsoBorder, RoundedCornerShape(20.dp))
                        .padding(20.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(20.dp)
                ) {
                    Column(modifier = Modifier.weight(1f)) {
                        Text("Heart rate", fontSize = 13.sp, color = PulsoInkMuted)
                        Row(verticalAlignment = Alignment.Bottom, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            Text(
                                text = liveState.bpm?.let { Math.round(it).toString() } ?: "—",
                                fontSize = 68.sp,
                                fontWeight = FontWeight.Medium,
                                fontFamily = FontFamily.Monospace,
                                color = PulsoRed,
                                lineHeight = 68.sp
                            )
                            Text("BPM", fontSize = 16.sp, color = PulsoInkMuted, modifier = Modifier.padding(bottom = 12.dp))
                        }
                        Text(
                            text = when (liveState.ppgState) {
                                "locked" -> "High-confidence lock"
                                "preliminary" -> "Refining pulse"
                                "no_contact" -> "Place fingertip on rear lens + flash"
                                "clipped" -> "Reduce finger pressure slightly"
                                "motion" -> "Hold hand steady"
                                "low_light" -> "Need brighter light"
                                else -> if (liveState.patientSelfTestActive || liveState.doctorHeartbeatActive) "Calibrating signal" else "Ready to measure"
                            },
                            fontSize = 13.sp,
                            fontWeight = FontWeight.Medium,
                            color = if (liveState.ppgState == "locked") PulsoGood else PulsoInk
                        )
                        Text(
                            "SQI ${liveState.signalQuality}% · Flash ${if (liveState.torchActive) "ON" else "OFF"} · Cam ${liveState.activeCamera.uppercase()}",
                            fontSize = 12.sp,
                            fontFamily = FontFamily.Monospace,
                            color = PulsoInkSecondary
                        )
                    }

                    // Compact shared CameraX preview (zero extra camera session / negligible CPU!)
                    Column(horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(4.dp)) {
                        Box(
                            modifier = Modifier
                                .size(width = 128.dp, height = 96.dp)
                                .clip(RoundedCornerShape(12.dp))
                                .background(Color(0xFF111827))
                                .border(1.dp, PulsoBorder, RoundedCornerShape(12.dp))
                        ) {
                            AndroidView(
                                factory = { ctx ->
                                    PreviewView(ctx).apply {
                                        scaleType = PreviewView.ScaleType.FILL_CENTER
                                        implementationMode = PreviewView.ImplementationMode.COMPATIBLE
                                        onAttachPreview(this)
                                    }
                                },
                                modifier = Modifier.fillMaxSize()
                            )
                        }
                        Text("Lens preview", fontSize = 10.sp, color = PulsoInkMuted)
                    }
                }

                // Independent Patient Self-Test Start / Stop Controls
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.spacedBy(12.dp),
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Button(
                        enabled = !liveState.patientSelfTestActive,
                        onClick = onStartSelfTest,
                        shape = RoundedCornerShape(12.dp),
                        colors = ButtonDefaults.buttonColors(containerColor = PulsoRed, contentColor = Color.White),
                        modifier = Modifier.weight(1f).height(48.dp)
                    ) {
                        Text("Start self-test", fontWeight = FontWeight.Medium)
                    }
                    OutlinedButton(
                        enabled = liveState.patientSelfTestActive,
                        onClick = onStopSelfTest,
                        shape = RoundedCornerShape(12.dp),
                        modifier = Modifier.weight(1f).height(48.dp)
                    ) {
                        Text("Stop self-test", fontWeight = FontWeight.Medium, color = PulsoInk)
                    }
                }
                if (liveState.doctorCameraActive || liveState.doctorHeartbeatActive) {
                    Text(
                        text = "Doctor monitoring is independently active — stopping self-test will not interrupt the doctor's session.",
                        fontSize = 12.sp,
                        color = PulsoInkSecondary
                    )
                }

                val alert = liveState.cameraError ?: liveState.resourceNote ?: liveState.warningMessage
                if (!alert.isNullOrBlank()) {
                    Text(
                        text = alert,
                        fontSize = 13.sp,
                        color = PulsoWarn,
                        modifier = Modifier
                            .fillMaxWidth()
                            .background(PulsoWarnBg, RoundedCornerShape(12.dp))
                            .border(1.dp, PulsoWarnBorder, RoundedCornerShape(12.dp))
                            .padding(14.dp)
                    )
                }

                PulseWaveformChart(
                    samples = liveState.waveform,
                    active = liveState.patientSelfTestActive || liveState.doctorHeartbeatActive,
                    height = 190.dp
                )

                Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                    MetricBox("HRV (RMSSD)", liveState.hrvRmssd?.let { "$it ms" } ?: "—", Modifier.weight(1f))
                    MetricBox("Resp. rate", liveState.respiratoryRate?.let { "$it /min" } ?: "—", Modifier.weight(1f))
                    MetricBox("Perfusion", liveState.perfusionIndex?.let { "$it%" } ?: "—", Modifier.weight(1f))
                    MetricBox("Channel", liveState.dominantChannel ?: "—", Modifier.weight(1f))
                }

                Column(
                    modifier = Modifier
                        .fillMaxWidth()
                        .background(PulsoSurface, RoundedCornerShape(16.dp))
                        .border(1.dp, PulsoBorder, RoundedCornerShape(16.dp))
                        .padding(16.dp),
                    verticalArrangement = Arrangement.spacedBy(4.dp)
                ) {
                    Text("Finger placement guide", fontSize = 14.sp, fontWeight = FontWeight.Medium, color = PulsoInk)
                    Text(
                        "Use the small preview above to confirm your fingertip covers BOTH the rear lens and flash lightly. A steady warm-red image means good contact.",
                        fontSize = 13.sp,
                        color = PulsoInkSecondary,
                        lineHeight = 19.sp
                    )
                    Spacer(Modifier.height(2.dp))
                    Text(
                        "Thermal safety: flashlight pauses automatically after 25 seconds of continuous use.",
                        fontSize = 12.sp,
                        color = PulsoInkMuted
                    )
                }
            }
        }
    }
}

@Composable
private fun MetricBox(label: String, value: String, modifier: Modifier = Modifier) {
    Column(
        modifier = modifier
            .background(PulsoSurface, RoundedCornerShape(14.dp))
            .border(1.dp, PulsoBorder, RoundedCornerShape(14.dp))
            .padding(14.dp)
    ) {
        Text(label, fontSize = 11.sp, color = PulsoInkMuted)
        Text(value, fontSize = 16.sp, fontWeight = FontWeight.Medium, fontFamily = FontFamily.Monospace, color = PulsoInk)
    }
}
