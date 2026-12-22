package com.pulso.hospital.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.ArrowBack
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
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
                    if (liveState.torchActive) "Rear camera and flashlight active" else "Rear camera active",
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
                Text(if (liveState.wsConnected) "Syncing" else "Local", fontSize = 11.sp, color = PulsoInkSecondary)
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
                // Big BPM readout panel
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .background(PulsoSurface, RoundedCornerShape(20.dp))
                        .border(1.dp, PulsoBorder, RoundedCornerShape(20.dp))
                        .padding(24.dp),
                    verticalAlignment = Alignment.Bottom,
                    horizontalArrangement = Arrangement.SpaceBetween
                ) {
                    Column {
                        Text("Heart rate", fontSize = 13.sp, color = PulsoInkMuted)
                        Row(verticalAlignment = Alignment.Bottom, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            Text(
                                text = liveState.bpm?.let { Math.round(it).toString() } ?: "—",
                                fontSize = 76.sp,
                                fontWeight = FontWeight.Medium,
                                fontFamily = FontFamily.Monospace,
                                color = PulsoRed,
                                lineHeight = 76.sp
                            )
                            Text(
                                "BPM",
                                fontSize = 18.sp,
                                color = PulsoInkMuted,
                                modifier = Modifier.padding(bottom = 14.dp)
                            )
                        }
                    }

                    Column(horizontalAlignment = Alignment.End, verticalArrangement = Arrangement.spacedBy(6.dp)) {
                        Text(
                            text = when (liveState.ppgState) {
                                "locked" -> "High-confidence lock"
                                "preliminary" -> "Refining pulse"
                                "no_contact" -> "Place fingertip on camera"
                                "clipped" -> "Reduce finger pressure"
                                "motion" -> "Hold hand steady"
                                "low_light" -> "Need brighter light"
                                else -> "Calibrating signal"
                            },
                            fontSize = 14.sp,
                            fontWeight = FontWeight.Medium,
                            color = if (liveState.ppgState == "locked") PulsoGood else PulsoInk
                        )
                        Text(
                            "Signal quality ${liveState.signalQuality}% · ${liveState.fps.toInt()} FPS",
                            fontSize = 12.sp,
                            fontFamily = FontFamily.Monospace,
                            color = PulsoInkSecondary
                        )
                    }
                }

                // Error / guidance banner (never stale!)
                val alert = liveState.cameraError ?: liveState.warningMessage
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

                // Live crimson waveform oscilloscope
                PulseWaveformChart(
                    samples = liveState.waveform,
                    active = liveState.cameraStreaming,
                    height = 200.dp
                )

                // Secondary metrics strip
                Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                    MetricBox("HRV (RMSSD)", liveState.hrvRmssd?.let { "$it ms" } ?: "—", Modifier.weight(1f))
                    MetricBox("Resp. rate", liveState.respiratoryRate?.let { "$it /min" } ?: "—", Modifier.weight(1f))
                    MetricBox("Perfusion", liveState.perfusionIndex?.let { "$it%" } ?: "—", Modifier.weight(1f))
                    MetricBox("Channel", liveState.dominantChannel ?: "—", Modifier.weight(1f))
                }

                // Placement instructions
                Column(
                    modifier = Modifier
                        .fillMaxWidth()
                        .background(PulsoSurface, RoundedCornerShape(16.dp))
                        .border(1.dp, PulsoBorder, RoundedCornerShape(16.dp))
                        .padding(18.dp),
                    verticalArrangement = Arrangement.spacedBy(4.dp)
                ) {
                    Text("How to place your finger", fontSize = 14.sp, fontWeight = FontWeight.Medium, color = PulsoInk)
                    Text(
                        "Rest your fingertip gently over BOTH the rear camera lens and LED flashlight. Do not press hard. Keep still for 15–20 seconds for a locked reading.",
                        fontSize = 13.sp,
                        color = PulsoInkSecondary,
                        lineHeight = 19.sp
                    )
                    Spacer(Modifier.height(2.dp))
                    Text(
                        "Thermal safety: the flashlight automatically pauses after 25 seconds of continuous illumination.",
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
