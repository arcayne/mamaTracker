package dev.mamatracker.app.platform

import android.app.NotificationManager
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.pm.ApplicationInfo
import android.content.pm.PackageManager
import android.service.notification.NotificationListenerService
import androidx.core.content.edit
import dev.mamatracker.app.core.AppListRules
import dev.mamatracker.app.core.Config
import dev.mamatracker.app.core.CurationEnv
import dev.mamatracker.app.core.InstalledApp
import dev.mamatracker.app.core.KeyValueStore
import kotlinx.coroutines.delay
import java.util.concurrent.ConcurrentHashMap

/** A preferences file of its own, so curation can never damage what tracking keeps in [AppPrefs]. */
class PrefsKeyValueStore(context: Context, name: String) : KeyValueStore {
    private val p = context.getSharedPreferences(name, Context.MODE_PRIVATE)

    override fun get(key: String): String? = p.getString(key, null)
    override fun put(key: String, value: String?) = p.edit { if (value == null) remove(key) else putString(key, value) }
}

/** What this file needs from the notification listener, which lives beside the other services. */
interface ListenerLink {
    val component: ComponentName
    fun connected(): Boolean
    /** Asks for Do Not Disturb back. False when no listener is bound to ask through, or Android does not allow it. */
    fun restoreDnd(): Boolean
    /** Clears what is showing and should not be. */
    fun sweep()
}

/** The phone's side of curation: installed apps, Do Not Disturb, notification access. */
class PhoneCuration(private val context: Context, private val listener: ListenerLink) : CurationEnv {
    private val pm get() = context.packageManager
    private val system = ConcurrentHashMap<String, Boolean>()

    /**
     * Needs the QUERY_ALL_PACKAGES permission in the manifest. Without it Android hands over a
     * short list that still holds Seguiment, the server takes that list as the baseline, and
     * every app someone installed is announced as a stray on the day the permission is added.
     */
    override fun installed(): List<InstalledApp> {
        val launcher = Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LAUNCHER)
        val withIcon = pm.queryIntentActivities(launcher, 0).mapTo(HashSet()) { it.activityInfo.packageName }
        return pm.getInstalledPackages(0).mapNotNull { p ->
            val cameWithPhone = cameWithPhone(p.applicationInfo ?: return@mapNotNull null)
            system[p.packageName] = cameWithPhone
            if (cameWithPhone && p.packageName !in withIcon) return@mapNotNull null
            InstalledApp(
                p.packageName, cameWithPhone, p.firstInstallTime.takeIf { it > 0 },
                AppListRules.installer { pm.getInstallSourceInfo(p.packageName).installingPackageName },
            )
        }
    }

    override fun label(pkg: String): String? =
        try {
            pm.getApplicationInfo(pkg, 0).loadLabel(pm).toString()
        } catch (e: Exception) {
            null
        }

    /** Whether the app came with the phone. Null when the phone does not know the app. */
    fun isSystem(pkg: String): Boolean? =
        system[pkg] ?: try {
            cameWithPhone(pm.getApplicationInfo(pkg, 0)).also { system[pkg] = it }
        } catch (e: PackageManager.NameNotFoundException) {
            null
        }

    /** An update to an app that came with the phone is still that app. */
    private fun cameWithPhone(info: ApplicationInfo): Boolean =
        info.flags and (ApplicationInfo.FLAG_SYSTEM or ApplicationInfo.FLAG_UPDATED_SYSTEM_APP) != 0

    /** Do Not Disturb as it is now. Null when Android does not say. */
    fun dndNow(): Boolean? =
        when (context.getSystemService(NotificationManager::class.java).currentInterruptionFilter) {
            NotificationManager.INTERRUPTION_FILTER_UNKNOWN -> null
            NotificationManager.INTERRUPTION_FILTER_ALL -> false
            else -> true
        }

    override suspend fun dndOn(restore: Boolean): Boolean? {
        val now = dndNow()
        if (now != false || !restore || !listener.restoreDnd()) return now
        delay(Config.DND_SETTLE_MS)
        return dndNow()
    }

    /** Asked of Android each time: a cached answer could say "granted" after the access has gone. */
    override fun accessGranted(): Boolean =
        context.getSystemService(NotificationManager::class.java).isNotificationListenerAccessGranted(listener.component)

    override fun listenerConnected(): Boolean = listener.connected()

    override fun requestRebind() = NotificationListenerService.requestRebind(listener.component)

    override fun rulesChanged() = listener.sweep()
}
