package com.pulso.hospital.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.ArrowBack
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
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
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.pulso.hospital.data.BpReading
import com.pulso.hospital.data.LiveMonitoringUiState
import com.pulso.hospital.ui.theme.PulsoBorder
import com.pulso.hospital.ui.theme.PulsoCanvas
import com.pulso.hospital.ui.theme.PulsoInk
import com.pulso.hospital.ui.theme.PulsoInkMuted
import com.pulso.hospital.ui.theme.PulsoInkSecondary
import com.pulso.hospital.ui.theme.PulsoRed
import com.pulso.hospital.ui.theme.PulsoSurface
import com.pulso.hospital.ui.theme.PulsoWarn
import com.pulso.hospital.ui.theme.PulsoWarnBg
import com.pulso.hospital.ui.theme.PulsoWarnBorder
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

@Composable
fun BloodPressureScreen(
    liveState: LiveMonitoringUiState,
    onSubmitCuffReading: (BpReading) -> Unit,
    onBack: () -> Unit
) {
    var sysText by remember { mutableStateOf("") }
    var diaText by remember { mutableStateOf("") }
    var pulseText by remember { mutableStateOf("") }
    var noteMsg by remember { mutableStateOf<String?>(null) }

    val fmt = remember { SimpleDateFormat("HH:mm:ss", Locale.getDefault()) }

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
                Text("Blood pressure", fontSize = 18.sp, fontWeight = FontWeight.Medium, color = PulsoInk)
                Text("Experimental optical trend + external cuff", fontSize = 12.sp, color = PulsoInkSecondary)
            }
        }

        Column(
            modifier = Modifier
                .fillMaxSize()
                .verticalScroll(rememberScrollState())
                .padding(24.dp),
            horizontalAlignment = Alignment.CenterHorizontally
        ) {
            Column(modifier = Modifier.widthIn(max = 860.dp).fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(16.dp)) {
                Text(
                    text = "Important medical notice: Camera-based blood pressure estimation is experimental and uncalibrated. Do not use optical estimates for diagnosis or treatment decisions. Use a validated cuff monitor whenever clinical accuracy is needed.",
                    fontSize = 13.sp,
                    color = PulsoWarn,
                    lineHeight = 19.sp,
                    modifier = Modifier
                        .fillMaxWidth()
                        .background(PulsoWarnBg, RoundedCornerShape(14.dp))
                        .border(1.dp, PulsoWarnBorder, RoundedCornerShape(14.dp))
                        .padding(14.dp)
                )

                Column(
                    modifier = Modifier
                        .fillMaxWidth()
                        .background(PulsoSurface, RoundedCornerShape(20.dp))
                        .border(1.dp, PulsoBorder, RoundedCornerShape(20.dp))
                        .padding(24.dp),
                    verticalArrangement = Arrangement.spacedBy(10.dp)
                ) {
                    Text(
                        if (liveState.latestBp?.isExperimental != false) "Experimental optical estimate" else "Latest cuff reading",
                        fontSize = 13.sp,
                        color = PulsoInkMuted
                    )
                    Text(
                        text = liveState.latestBp?.let { "${it.systolic}/${it.diastolic} mmHg" } ?: "Measurement unavailable",
                        fontSize = 44.sp,
                        fontWeight = FontWeight.Medium,
                        fontFamily = FontFamily.Monospace,
                        color = if (liveState.latestBp != null) PulsoInk else PulsoInkMuted
                    )
                    Text(
                        text = liveState.latestBp?.let {
                            "Updated ${fmt.format(Date(it.timestampMs))} · Signal quality ${it.signalQuality ?: liveState.signalQuality}%"
                        } ?: "Place your fingertip gently over the rear camera and flashlight to capture an experimental optical pulse trend.",
                        fontSize = 13.sp,
                        color = PulsoInkSecondary
                    )
                }

                // External / validated cuff entry (plus future BLE 0x1810 integration)
                Column(
                    modifier = Modifier
                        .fillMaxWidth()
                        .background(PulsoSurface, RoundedCornerShape(20.dp))
                        .border(1.dp, PulsoBorder, RoundedCornerShape(20.dp))
                        .padding(20.dp),
                    verticalArrangement = Arrangement.spacedBy(12.dp)
                ) {
                    Text("Record validated cuff reading", fontSize = 15.sp, fontWeight = FontWeight.Medium, color = PulsoInk)
                    Text("Supports manual cuff entry and is ready for Bluetooth SIG Blood Pressure Profile (0x1810) monitors.", fontSize = 12.sp, color = PulsoInkMuted)
                    Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                        OutlinedTextField(
                            value = sysText,
                            onValueChange = { sysText = it.filter(Char::isDigit).take(3) },
                            label = { Text("Systolic") },
                            keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number),
                            singleLine = true,
                            shape = RoundedCornerShape(10.dp),
                            modifier = Modifier.weight(1f)
                        )
                        OutlinedTextField(
                            value = diaText,
                            onValueChange = { diaText = it.filter(Char::isDigit).take(3) },
                            label = { Text("Diastolic") },
                            keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number),
                            singleLine = true,
                            shape = RoundedCornerShape(10.dp),
                            modifier = Modifier.weight(1f)
                        )
                        OutlinedTextField(
                            value = pulseText,
                            onValueChange = { pulseText = it.filter(Char::isDigit).take(3) },
                            label = { Text("Pulse") },
                            keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number),
                            singleLine = true,
                            shape = RoundedCornerShape(10.dp),
                            modifier = Modifier.weight(1f)
                        )
                    }
                    noteMsg?.let { Text(it, fontSize = 12.sp, color = PulsoInkSecondary) }
                    Button(
                        onClick = {
                            val s = sysText.toIntOrNull()
                            val d = diaText.toIntOrNull()
                            val p = pulseText.toIntOrNull()
                            if (s == null || d == null || s !in 40..300 || d !in 20..250 || s <= d) {
                                noteMsg = "Enter valid systolic and diastolic values (systolic > diastolic)."
                            } else {
                                onSubmitCuffReading(BpReading(s, d, p, 100, "manual_cuff", false, System.currentTimeMillis()))
                                sysText = ""; diaText = ""; pulseText = ""
                                noteMsg = "Saved and synced to doctor console."
                            }
                        },
                        shape = RoundedCornerShape(10.dp),
                        colors = ButtonDefaults.buttonColors(containerColor = PulsoRed, contentColor = Color.White),
                        modifier = Modifier.height(48.dp)
                    ) {
                        Text("Save cuff reading", fontWeight = FontWeight.Medium)
                    }
                }
            }
        }
    }
}
