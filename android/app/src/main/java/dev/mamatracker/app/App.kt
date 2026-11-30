package dev.mamatracker.app

import android.app.Application
import android.content.Context
import android.util.Log
import kotlinx.coroutines.CoroutineExceptionHandler
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.launch

/** An exception in a background job is logged, never allowed to end the process. */
val logErrors = CoroutineExceptionHandler { _, e -> Log.e("mamatracker", "background job failed", e) }

/** Whatever holds the object graph: [App] on the phone, a plain application in a test. */
interface GraphHost {
    val graph: Graph
}

class App : Application(), GraphHost {
    override lateinit var graph: Graph
        private set

    /** Lives as long as the process. For short work started outside a service or a screen, and the upload cycles. */
    val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default + logErrors)

    override fun onCreate() {
        super.onCreate()
        graph = Graph(this, scope)
        WatchdogWorker.schedule(this)
        // After a restart the SOS hold covers only what is left of its two hours (spec 5.3).
        scope.launch { graph.mode.setUnconfirmed(graph.queue.latestEventPressWallMs()) }
    }

    companion object {
        fun graph(context: Context): Graph = (context.applicationContext as GraphHost).graph
    }
}
