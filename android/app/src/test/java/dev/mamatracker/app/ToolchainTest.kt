package dev.mamatracker.app

import android.content.Context
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import org.junit.Assert.assertEquals
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.annotation.Config

@Serializable
private data class Probe(val a: Int)

@RunWith(AndroidJUnit4::class)
@Config(sdk = [34])
class ToolchainTest {
    @Test
    fun jvmCoroutinesAndSerializationRun() = runTest {
        assertEquals("""{"a":1}""", Json.encodeToString(Probe.serializer(), Probe(1)))
    }

    @Test
    fun robolectricLoadsResources() {
        val context = ApplicationProvider.getApplicationContext<Context>()
        assertEquals("Seguiment", context.getString(R.string.app_name))
    }
}
