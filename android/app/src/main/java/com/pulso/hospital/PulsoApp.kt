package com.pulso.hospital

import android.app.Application
import com.pulso.hospital.data.SessionStore

class PulsoApp : Application() {
    lateinit var sessionStore: SessionStore
        private set

    override fun onCreate() {
        super.onCreate()
        sessionStore = SessionStore(this)
    }
}
