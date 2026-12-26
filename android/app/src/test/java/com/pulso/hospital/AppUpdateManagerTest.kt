package com.pulso.hospital

import com.pulso.hospital.update.AppUpdateManager
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class AppUpdateManagerTest {
    @Test
    fun comparesSemanticVersionsCorrectly() {
        assertTrue(AppUpdateManager.isNewerVersion("2.0.1", "2.0.0"))
        assertTrue(AppUpdateManager.isNewerVersion("2.1.0", "2.0.0"))
        assertTrue(AppUpdateManager.isNewerVersion("2.1.4", "2.1.0"))
        assertTrue(AppUpdateManager.isNewerVersion("2.1.12", "2.1.4"))
        assertTrue(AppUpdateManager.isNewerVersion("2.1.12", "2.1.0"))
        assertTrue(AppUpdateManager.isNewerVersion("2.1.0", "2.0.9"))
        assertTrue(AppUpdateManager.isNewerVersion("10.0.0", "2.9.9"))
        assertFalse(AppUpdateManager.isNewerVersion("2.1.0", "2.1.0"))
        assertFalse(AppUpdateManager.isNewerVersion("1.9.9", "2.0.0"))
    }
}
