package com.pulso.hospital.ui

import androidx.camera.view.PreviewView
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.aspectRatio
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
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Checkbox
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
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
import com.pulso.hospital.data.PatientProfile
import com.pulso.hospital.ui.theme.PulsoBorder
import com.pulso.hospital.ui.theme.PulsoCanvas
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
fun MoodScreen(
    patient: PatientProfile,
    hasMoodConsent: Boolean,
    liveState: LiveMonitoringUiState,
    onAttachPreview: (PreviewView) -> Unit,
    onGrantConsent: (guardianName: String, relationship: String) -> Unit,
    onBack: () -> Unit
) {
    var guardianName by remember { mutableStateOf("") }
    var checked by remember { mutableStateOf(false) }

    Column(modifier = Modifier.fillMaxSize().background(PulsoCanvas)) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .background(PulsoSurface)
                .border(1.dp, PulsoBorder)
                .padding(horizontal = 16.dp, vertical = 12.dp),
            verticalAlignment = Alignment.CenterVertically
        ) {
            IconButton(onClick = onBack) {
                Icon(Icons.AutoMirrored.Outlined.ArrowBack, contentDescription = "Back", tint = PulsoInk)
            }
            Column {
                Text("Mood detection (experimental)", fontSize = 18.sp, fontWeight = FontWeight.Medium, color = PulsoInk)
                Text("On-device facial expression classification · zero video stored", fontSize = 12.sp, color = PulsoInkSecondary)
            }
        }

        Column(
            modifier = Modifier
                .fillMaxSize()
                .verticalScroll(rememberScrollState())
                .padding(24.dp),
            horizontalAlignment = Alignment.CenterHorizontally
        ) {
            Column(modifier = Modifier.widthIn(max = 820.dp).fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(16.dp)) {
                Text(
                    "Experimental facial expression screening only. These categories do not establish a person's emotional or mental state and are not psychological diagnoses. Facial videos are never recorded or stored.",
                    fontSize = 13.sp,
                    color = PulsoWarn,
                    lineHeight = 19.sp,
                    modifier = Modifier
                        .fillMaxWidth()
                        .background(PulsoWarnBg, RoundedCornerShape(14.dp))
                        .border(1.dp, PulsoWarnBorder, RoundedCornerShape(14.dp))
                        .padding(14.dp)
                )

                if (patient.isMinor && !hasMoodConsent) {
                    Column(
                        modifier = Modifier
                            .fillMaxWidth()
                            .background(PulsoSurface, RoundedCornerShape(20.dp))
                            .border(1.dp, PulsoBorder, RoundedCornerShape(20.dp))
                            .padding(24.dp),
                        verticalArrangement = Arrangement.spacedBy(12.dp)
                    ) {
                        Text("Guardian / hospital consent required", fontSize = 17.sp, fontWeight = FontWeight.Medium, color = PulsoInk)
                        Text(
                            "Because this patient is under 18, a parent, legal guardian, or authorized hospital representative must explicitly consent before on-device facial expression screening begins.",
                            fontSize = 13.sp,
                            color = PulsoInkSecondary,
                            lineHeight = 19.sp
                        )
                        OutlinedTextField(
                            value = guardianName,
                            onValueChange = { guardianName = it },
                            label = { Text("Guardian / representative full name") },
                            singleLine = true,
                            shape = RoundedCornerShape(12.dp),
                            modifier = Modifier.fillMaxWidth()
                        )
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            Checkbox(checked = checked, onCheckedChange = { checked = it })
                            Text(
                                "I authorize on-device experimental expression screening (no video stored).",
                                fontSize = 13.sp,
                                color = PulsoInk
                            )
                        }
                        Button(
                            enabled = checked && guardianName.trim().isNotEmpty(),
                            onClick = { onGrantConsent(guardianName.trim(), "guardian") },
                            shape = RoundedCornerShape(12.dp),
                            colors = ButtonDefaults.buttonColors(containerColor = PulsoRed, contentColor = Color.White),
                            modifier = Modifier.fillMaxWidth().height(50.dp)
                        ) {
                            Text("Consent & start expression screening")
                        }
                    }
                } else {
                    Box(
                        modifier = Modifier
                            .fillMaxWidth()
                            .aspectRatio(4f / 3f)
                            .clip(RoundedCornerShape(20.dp))
                            .background(Color(0xFF111827))
                            .border(1.dp, PulsoBorder, RoundedCornerShape(20.dp))
                    ) {
                        AndroidView(
                            factory = { ctx ->
                                PreviewView(ctx).apply {
                                    scaleType = PreviewView.ScaleType.FILL_CENTER
                                    onAttachPreview(this)
                                }
                            },
                            modifier = Modifier.fillMaxSize()
                        )
                    }

                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .background(PulsoSurface, RoundedCornerShape(18.dp))
                            .border(1.dp, PulsoBorder, RoundedCornerShape(18.dp))
                            .padding(20.dp),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Column {
                            Text("Experimental expression result", fontSize = 12.sp, color = PulsoInkMuted)
                            Text(
                                text = liveState.latestMood?.category?.label ?: if (liveState.faceDetected) "Analyzing..." else "Face not detected",
                                fontSize = 24.sp,
                                fontWeight = FontWeight.Medium,
                                color = PulsoInk
                            )
                        }
                        Text(
                            text = liveState.latestMood?.let { "${Math.round(it.confidence * 100)}% conf." } ?: "—",
                            fontSize = 14.sp,
                            fontFamily = FontFamily.Monospace,
                            color = PulsoInkSecondary,
                            modifier = Modifier
                                .background(PulsoGoodBg, RoundedCornerShape(999.dp))
                                .padding(horizontal = 12.dp, vertical = 6.dp)
                        )
                    }
                }
            }
        }
    }
}
