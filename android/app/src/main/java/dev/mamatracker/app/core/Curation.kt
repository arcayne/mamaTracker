package dev.mamatracker.app.core

import kotlinx.serialization.json.Json
import java.security.MessageDigest

/** One app the phone reports. No label: labels are slow to read and are fetched only for a list that is sent. */
data class InstalledApp(val pkg: String, val system: Boolean, val installedAtMs: Long?)

/** The curation side of a check-in, as the uploader sees it (docs/curation/contract.md, section 1). */
interface CurationPort {
    /** The block for this check-in. */
    suspend fun block(): CurationDto

    /** The answer to a request that carried [sent]. [answer] is null when the server stored no block. */
    fun onAnswer(sent: CurationDto, answer: CurationAnswerDto?)
}

/** What the reporter asks of the phone. Implemented in `platform/`. */
interface CurationEnv {
    /**
     * The apps this phone reports: every app that someone installed, and each app that came with
     * the phone and has an icon in the launcher. The set must stay the same from one version of
     * the app to the next: an app that someone installed and that appears for the first time is
     * announced as a stray (curation contract, rule 2).
     */
    fun installed(): List<InstalledApp>

    /** The app's name on the phone, or null when it cannot be read. */
    fun label(pkg: String): String?

    /**
     * Whether Do Not Disturb is on, or null when the phone cannot say. With [restore], and when it
     * is off, the phone first tries to switch it back on and answers what it finds afterwards.
     */
    suspend fun dndOn(restore: Boolean): Boolean?

    /** The admin has given Seguiment notification access in the phone's settings. */
    fun accessGranted(): Boolean

    /** Android has bound the listener, so it is receiving notifications. */
    fun listenerConnected(): Boolean

    /** Asks Android to bind the listener again. */
    fun requestRebind()

    /** The switch or a mark has changed: what is showing is judged again. */
    fun rulesChanged()
}

/**
 * Builds the curation block and applies the answer. Everything here runs inside the upload cycle,
 * after the tracking work of the same request has been decided, and the uploader drops any
 * exception from here: curation never costs a fix or an SOS.
 */
class CurationReporter(
    private val env: CurationEnv,
    private val store: KeyValueStore,
    private val counts: NotificationCounts,
    private val clocks: Clocks,
    /** Seguiment's own package: a list of apps without it is not sent. */
    private val self: String,
) : CurationPort {
    /** Read by the listener for every notification, so kept in memory. */
    @Volatile
    var rules: ClearingRules = loadRules()
        private set

    /** The installed apps are looked at with the next block, whatever the time since the last look. */
    @Volatile
    private var lookNow = true
    private var lastLookElapsedMs = 0L
    private var unboundSinceElapsedMs: Long? = null

    /**
     * Do Not Disturb has been on at least once since Seguiment was installed. Until then it is a
     * phone not yet set up, and Seguiment does not switch Do Not Disturb on by itself.
     */
    val dndSeenOn: Boolean get() = store.get(DND_SEEN_ON) != null

    fun noteDndOn() {
        if (!dndSeenOn) store.put(DND_SEEN_ON, "1")
    }

    /** An app has just been installed: the next block looks at the list at once. */
    fun appInstalled() {
        lookNow = true
    }

    override suspend fun block(): CurationDto {
        val now = clocks.wallMs()
        val dnd = env.dndOn(restore = dndSeenOn)
        if (dnd == true) noteDndOn()
        return CurationDto(
            apps = snapshotIfDue(now),
            notificationCounts = counts.rows(now),
            dndOn = dnd,
            notificationAccess = access(),
        )
    }

    override fun onAnswer(sent: CurationDto, answer: CurationAnswerDto?) {
        // No answer: the block was skipped or could not be stored. The switch and the marks stay
        // (contract, "What the phone gets back", rule 4), and a list of apps goes again later.
        if (answer == null) return
        sent.apps?.let { apps ->
            store.put(APPS_FINGERPRINT, fingerprint(apps.map { Triple(it.pkg, it.system, it.installedAt) }))
            store.put(APPS_SENT_AT, clocks.wallMs().toString())
        }
        val next = ClearingRules(answer.clearing, answer.marks)
        if (next != rules) {
            store.put(RULES, Json.encodeToString(CurationAnswerDto.serializer(), answer))
            rules = next
            env.rulesChanged()
        }
    }

    /**
     * The full list, or null when the server has it already. The list is looked at every
     * [Config.APPS_CHECK_MS] at most, since live mode checks in every minute; a list the server
     * did not answer is therefore tried again at the next look, not with every request.
     */
    private fun snapshotIfDue(nowWallMs: Long): List<AppDto>? {
        val elapsed = clocks.elapsedMs()
        if (!lookNow && elapsed - lastLookElapsedMs < Config.APPS_CHECK_MS) return null
        lookNow = false // before the list is read, so an app installed meanwhile asks for another look
        lastLookElapsedMs = elapsed
        val apps = env.installed().sortedBy { it.pkg }.map { Triple(it.pkg, it.system, it.installedAtMs?.let(IsoTime::format)) }
        // The server ignores a list without Seguiment or with too many apps, and it cannot say so.
        if (apps.none { it.first == self } || apps.size > Config.MAX_APPS) return null
        val sentAt = store.get(APPS_SENT_AT)?.toLongOrNull()
        val recent = sentAt != null && nowWallMs - sentAt in 0 until Config.APPS_RESEND_MS
        if (recent && fingerprint(apps) == store.get(APPS_FINGERPRINT)) return null
        // Labels are slow to read, and reading them cannot be interrupted. The server shows the
        // package for an app without one, so they are read only while the time lasts: a block
        // that comes too late is dropped whole, list and all.
        val labelsUntil = clocks.elapsedMs() + Config.LABELS_BUDGET_MS
        return apps.map { (pkg, system, installedAt) ->
            AppDto(pkg, if (clocks.elapsedMs() < labelsUntil) env.label(pkg) else null, system, installedAt)
        }
    }

    /**
     * `false` only when it is certain: access taken away, or the listener left unbound for
     * [Config.LISTENER_GRACE_MS]. After a restart Android needs a moment to bind it, and a
     * "lost" sent then would be a false alarm. Meanwhile the state is "not reported".
     */
    private fun access(): Boolean? {
        if (!env.accessGranted()) {
            unboundSinceElapsedMs = null
            return false
        }
        if (env.listenerConnected()) {
            unboundSinceElapsedMs = null
            return true
        }
        env.requestRebind()
        val now = clocks.elapsedMs()
        val since = unboundSinceElapsedMs ?: now.also { unboundSinceElapsedMs = it }
        return if (now - since >= Config.LISTENER_GRACE_MS) false else null
    }

    private fun loadRules(): ClearingRules =
        try {
            store.get(RULES)?.let { Json.decodeFromString(CurationAnswerDto.serializer(), it) }
                ?.let { ClearingRules(it.clearing, it.marks) } ?: ClearingRules()
        } catch (e: Exception) {
            ClearingRules() // unreadable: clear nothing until the server answers again
        }

    private companion object {
        const val RULES = "rules"
        const val APPS_FINGERPRINT = "apps_fingerprint"
        const val APPS_SENT_AT = "apps_sent_at"
        const val DND_SEEN_ON = "dnd_seen_on"

        /**
         * Changes when an app comes or goes, or when an install time changes (an app removed and
         * installed again). Labels are left out: a new name alone goes with the daily list.
         */
        fun fingerprint(apps: List<Triple<String, Boolean, String?>>): String =
            MessageDigest.getInstance("SHA-256")
                .digest(apps.joinToString("\n") { (pkg, system, installedAt) -> "$pkg|$system|$installedAt" }.toByteArray())
                .joinToString("") { "%02x".format(it) }
    }
}
