package com.pulso.hospital.ui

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
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.ExposedDropdownMenuBox
import androidx.compose.material3.ExposedDropdownMenuDefaults
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.pulso.hospital.data.AppUpdateInfo
import com.pulso.hospital.data.GenderOption
import com.pulso.hospital.ui.theme.PulsoBorder
import com.pulso.hospital.ui.theme.PulsoCanvas
import com.pulso.hospital.ui.theme.PulsoInk
import com.pulso.hospital.ui.theme.PulsoInkMuted
import com.pulso.hospital.ui.theme.PulsoInkSecondary
import com.pulso.hospital.ui.theme.PulsoRed
import com.pulso.hospital.ui.theme.PulsoRedBorder
import com.pulso.hospital.ui.theme.PulsoRedDark
import com.pulso.hospital.ui.theme.PulsoRedSoft
import com.pulso.hospital.ui.theme.PulsoSurface

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun PatientAuthScreen(
    loading: Boolean,
    errorMessage: String?,
    availableUpdate: AppUpdateInfo? = null,
    updateProgress: Int? = null,
    onInstallUpdate: () -> Unit = {},
    onLogin: (username: String, passwordOrPin: String) -> Unit,
    onRegister: (fullName: String, age: Int, gender: String, room: String?, username: String, passwordOrPin: String) -> Unit
) {
    var isRegister by remember { mutableStateOf(false) }
    var fullName by remember { mutableStateOf("") }
    var ageText by remember { mutableStateOf("") }
    var roomText by remember { mutableStateOf("") }
    var gender by remember { mutableStateOf(GenderOption.MALE) }
    var genderExpanded by remember { mutableStateOf(false) }
    var username by remember { mutableStateOf("") }
    var password by remember { mutableStateOf("") }
    var localError by remember { mutableStateOf<String?>(null) }

    Box(
        modifier = Modifier
            .fillMaxSize()
            .background(PulsoCanvas)
            .padding(24.dp),
        contentAlignment = Alignment.Center
    ) {
        Column(
            modifier = Modifier
                .widthIn(max = 520.dp)
                .fillMaxWidth()
                .verticalScroll(rememberScrollState())
                .background(PulsoSurface, RoundedCornerShape(20.dp))
                .border(1.dp, PulsoBorder, RoundedCornerShape(20.dp))
                .padding(28.dp),
            verticalArrangement = Arrangement.spacedBy(14.dp)
        ) {
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(12.dp)
            ) {
                PulsoLogoMark(44.dp)
                Column {
                    Text("Pulso", fontSize = 22.sp, fontWeight = FontWeight.SemiBold, color = PulsoInk)
                    Text(
                        if (isRegister) "Create patient account · username & PIN" else "Patient sign in · no Google login needed",
                        fontSize = 13.sp,
                        color = PulsoInkSecondary
                    )
                }
            }

            if (availableUpdate != null) {
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .background(PulsoRedSoft, RoundedCornerShape(12.dp))
                        .border(1.dp, PulsoRedBorder, RoundedCornerShape(12.dp))
                        .padding(horizontal = 12.dp, vertical = 8.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.SpaceBetween
                ) {
                    Text(
                        if (updateProgress != null) "Downloading v${availableUpdate.versionName} ($updateProgress%)" else "App update v${availableUpdate.versionName} ready",
                        fontSize = 12.sp,
                        fontWeight = FontWeight.Medium,
                        color = PulsoRedDark
                    )
                    TextButton(enabled = updateProgress == null, onClick = onInstallUpdate) {
                        Text(if (updateProgress != null) "$updateProgress%" else "Update", color = PulsoRed, fontWeight = FontWeight.SemiBold)
                    }
                }
            }

            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .background(PulsoCanvas, RoundedCornerShape(12.dp))
                    .border(1.dp, PulsoBorder, RoundedCornerShape(12.dp))
                    .padding(4.dp),
                horizontalArrangement = Arrangement.spacedBy(4.dp)
            ) {
                TextButton(
                    onClick = { isRegister = false; localError = null },
                    modifier = Modifier
                        .weight(1f)
                        .background(if (!isRegister) PulsoSurface else Color.Transparent, RoundedCornerShape(8.dp))
                ) {
                    Text("Sign in", color = if (!isRegister) PulsoRed else PulsoInkSecondary, fontWeight = FontWeight.Medium)
                }
                TextButton(
                    onClick = { isRegister = true; localError = null },
                    modifier = Modifier
                        .weight(1f)
                        .background(if (isRegister) PulsoSurface else Color.Transparent, RoundedCornerShape(8.dp))
                ) {
                    Text("Create account", color = if (isRegister) PulsoRed else PulsoInkSecondary, fontWeight = FontWeight.Medium)
                }
            }

            Spacer(Modifier.height(4.dp))

            if (isRegister) {
                OutlinedTextField(
                    value = fullName,
                    onValueChange = { fullName = it },
                    label = { Text("Full name") },
                    singleLine = true,
                    shape = RoundedCornerShape(12.dp),
                    modifier = Modifier.fillMaxWidth()
                )
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.spacedBy(12.dp)
                ) {
                    OutlinedTextField(
                        value = ageText,
                        onValueChange = { if (it.length <= 3) ageText = it.filter(Char::isDigit) },
                        label = { Text("Age") },
                        singleLine = true,
                        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number),
                        shape = RoundedCornerShape(12.dp),
                        modifier = Modifier.weight(0.4f)
                    )
                    ExposedDropdownMenuBox(
                        expanded = genderExpanded,
                        onExpandedChange = { genderExpanded = it },
                        modifier = Modifier.weight(0.6f)
                    ) {
                        OutlinedTextField(
                            value = gender.label,
                            onValueChange = {},
                            readOnly = true,
                            label = { Text("Gender") },
                            trailingIcon = { ExposedDropdownMenuDefaults.TrailingIcon(expanded = genderExpanded) },
                            shape = RoundedCornerShape(12.dp),
                            modifier = Modifier
                                .menuAnchor()
                                .fillMaxWidth()
                        )
                        ExposedDropdownMenu(
                            expanded = genderExpanded,
                            onDismissRequest = { genderExpanded = false }
                        ) {
                            GenderOption.entries.forEach { opt ->
                                DropdownMenuItem(
                                    text = { Text(opt.label) },
                                    onClick = { gender = opt; genderExpanded = false }
                                )
                            }
                        }
                    }
                }
                OutlinedTextField(
                    value = roomText,
                    onValueChange = { roomText = it },
                    label = { Text("Ward / Room (optional)") },
                    singleLine = true,
                    shape = RoundedCornerShape(12.dp),
                    modifier = Modifier.fillMaxWidth()
                )
            }

            OutlinedTextField(
                value = username,
                onValueChange = { username = it.trim().lowercase() },
                label = { Text("Username") },
                singleLine = true,
                shape = RoundedCornerShape(12.dp),
                modifier = Modifier.fillMaxWidth()
            )
            OutlinedTextField(
                value = password,
                onValueChange = { password = it },
                label = { Text("Password or PIN (min 4 characters)") },
                singleLine = true,
                visualTransformation = PasswordVisualTransformation(),
                shape = RoundedCornerShape(12.dp),
                modifier = Modifier.fillMaxWidth()
            )

            val shownError = localError ?: errorMessage
            if (!shownError.isNullOrBlank()) {
                Text(
                    text = shownError,
                    color = PulsoRedDark,
                    fontSize = 13.sp,
                    modifier = Modifier
                        .fillMaxWidth()
                        .background(PulsoRedSoft, RoundedCornerShape(10.dp))
                        .border(1.dp, PulsoRedBorder, RoundedCornerShape(10.dp))
                        .padding(12.dp)
                )
            }

            Button(
                enabled = !loading,
                onClick = {
                    localError = null
                    if (isRegister) {
                        val age = ageText.toIntOrNull()
                        when {
                            fullName.isBlank() -> localError = "Please enter your full name."
                            age == null || age !in 0..120 -> localError = "Please enter a valid age (0-120)."
                            username.length < 3 -> localError = "Username must be at least 3 characters."
                            password.length < 4 -> localError = "Password or PIN must be at least 4 characters."
                            else -> onRegister(fullName, age, gender.apiValue, roomText.trim().ifBlank { null }, username, password)
                        }
                    } else {
                        if (username.isBlank() || password.isBlank()) {
                            localError = "Enter your username and password/PIN."
                        } else {
                            onLogin(username, password)
                        }
                    }
                },
                shape = RoundedCornerShape(12.dp),
                colors = ButtonDefaults.buttonColors(containerColor = PulsoRed, contentColor = Color.White),
                modifier = Modifier
                    .fillMaxWidth()
                    .height(52.dp)
            ) {
                Text(
                    text = if (loading) "Please wait..." else if (isRegister) "Create account" else "Sign in",
                    fontSize = 15.sp,
                    fontWeight = FontWeight.Medium
                )
            }

            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.Center,
                verticalAlignment = Alignment.CenterVertically
            ) {
                Text(
                    if (isRegister) "Already registered?" else "First time here?",
                    fontSize = 13.sp,
                    color = PulsoInkMuted
                )
                TextButton(onClick = { isRegister = !isRegister; localError = null }) {
                    Text(
                        if (isRegister) "Sign in" else "Create patient account",
                        fontSize = 13.sp,
                        fontWeight = FontWeight.Medium,
                        color = PulsoRed
                    )
                }
            }
        }
    }
}
