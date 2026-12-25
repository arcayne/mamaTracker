package dev.mamatracker.app.core

import kotlinx.serialization.json.Json
import java.security.MessageDigest

/** One app the phone reports. No label: labels are slow to read and are fetched only for a list that is sent. */
data class InstalledApp(
    val pkg: String,
    val system: Boolean,
    val installedAtMs: Long?,
    /** As [AppListRules.installer] gives it: a package name, empty for none, null when not read. */
    val installer: String? = null,
)

/** The curation side of a check-in, as the uploader sees it (docs/curation/contract.md, section 1). */
interface CurationPort {
    /** The block for this check-in. */
    suspend fun block(): CurationDto

    /** The answer to a request that carried [sent]. [answer] is null when the server stored no block. */
    fun onAnswer(sent: CurationDto, answer: CurationAnswerDto?)

    /**
     * Something about curation did not work in this cycle. [what] names the kind of failure,
     * never an exception's message. A list of apps that was not sent also names the first package
     * the server would refuse. Kept for the setup checklist only, never sent or logged: the cycle
     * itself goes on.
     */
    fun onProblem(what: String)
}

/** The last thing about curation that did not work, and when. */
data class CurationProblem(val what: String, val wallMs: Long)

/**
 * The server's rules for a list of apps (`parseApps` in supabase/functions/_shared/curation.ts,
 * and the database for the first one). It ignores a list that breaks one and cannot say so, so
 * such a list is not sent. A test compares the pattern and the length with the server's file.
 */
object AppListRules {
    const val PACKAGE = """^[A-Za-z][A-Za-z0-9_]*(\.[A-Za-z0-9_]+)*$"""
    const val MAX_PACKAGE = 255
    private val pattern = Regex(PACKAGE)

    fun sendable(pkg: String): Boolean = pkg.length <= MAX_PACKAGE && pattern.matches(pkg)

    /** Sent for an app that Android names no installer for: one put there by cable, for instance. */
    const val NO_INSTALLER = ""

    /**
     * The installer of record as it is sent (curation contract, section 1): its package name,
     * [NO_INSTALLER] when Android names none, and null, which is "not reported", when the read
     * fails or gives a name the server would not take. It never throws, and it never costs an
     * app its place in the list.
     */
    fun installer(read: () -> String?): String? {
        val name = try {
            read()
        } catch (e: Exception) {
            return null
        }
        return when {
            name == null -> NO_INSTALLER
            sendable(name) -> name
            else -> null
        }
    }

    /**
     * Why the server would ignore this list, or null when it would take it. The whole list is
     * held back, never the one app: an app left out is a stray that nobody hears about.
     */
    fun refusal(packages: List<String>, self: String): String? {
        if (self !in packages) return "this app is not in it"
        if (packages.size > Config.MAX_APPS) return "more than ${Config.MAX_APPS} apps"
        val bad = packages.filterNot(::sendable)
        if (bad.isEmpty()) return null
        return "${bad.size} with a name the server does not take, first ${bad.first().take(80)}"
    }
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
     * is off, the phone first tries to switch it back on, where Android lets it ([DndRules]), and
     * answers what it finds afterwards.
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

/** What the phone may do about Do Not Disturb. */
object DndRules {
    /**
     * Whether Seguiment asks for Do Not Disturb back. From Android 15 (API 35) on, an app built
     * for it cannot switch the phone's own Do Not Disturb on: Android switches on a rule of the
     * app's own instead, a copy of the exceptions as they were that day, which does not follow
     * later changes made by hand. So there the phone is left alone, the state is reported as
     * it is, and the server tells the admins (docs/curation/contract.md, section 5).
     */
    fun canRestore(sdk: Int): Boolean = sdk < 35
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
    /** Lists handed to the uploader since a request that carried one last came back from the server. */
    private var listsWithoutReply = 0
    private var unboundSinceElapsedMs: Long? = null

    /**
     * When the server last answered a block, since the app started. Not stored: in live mode
     * that would be a write every minute.
     */
    @Volatile
    var answeredWallMs: Long? = null
        private set

    /** The last curation problem, for the setup checklist. Stored, so a restart does not hide it. */
    val problem: CurationProblem?
        get() = store.get(PROBLEM)?.let { stored ->
            val at = stored.substringBefore('|').toLongOrNull() ?: return null
            CurationProblem(stored.substringAfter('|'), at)
        }

    override fun onProblem(what: String) = store.put(PROBLEM, "${clocks.wallMs()}|$what")

    /**
     * The admins' choice, made on the setup checklist (row 12): switch Do Not Disturb back on
     * whenever it is found off. Off until an admin ticks it. Seeing Do Not Disturb on decides
     * nothing: a schedule or one tap by accident would otherwise leave the phone silent for good.
     */
    var keepDndOn: Boolean
        get() = store.get(KEEP_DND_ON) != null
        set(value) = store.put(KEEP_DND_ON, if (value) "1" else null)

    /** An app has just been installed: the next block looks at the list at once. */
    fun appInstalled() {
        lookNow = true
    }

    override suspend fun block(): CurationDto {
        val now = clocks.wallMs()
        val dnd = env.dndOn(restore = keepDndOn)
        return CurationDto(
            apps = snapshotIfDue(now),
            notificationCounts = counts.rows(now),
            dndOn = dnd,
            notificationAccess = access(),
        )
    }

    override fun onAnswer(sent: CurationDto, answer: CurationAnswerDto?) {
        // The request came back, with or without a curation answer: no quick retry of the list.
        if (sent.apps != null) listsWithoutReply = 0
        // No answer: the block was skipped or could not be stored. The switch and the marks stay
        // (contract, "What the phone gets back", rule 4), and a list of apps goes again later.
        if (answer == null) return
        answeredWallMs = clocks.wallMs()
        sent.apps?.let { apps ->
            store.put(APPS_FINGERPRINT, fingerprint(apps.map { Listed(it.pkg, it.system, it.installedAt, it.installer) }))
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
     *
     * A list whose request never came back (no network, a timeout, a refusal) is different: a new
     * app would wait for the next look and the check-in after it, an hour in normal mode. Such a
     * list goes again with the next check-in, [Config.APPS_QUICK_RETRIES] times at most, so that a
     * list that can never go does not cost every check-in its two seconds.
     */
    private fun snapshotIfDue(nowWallMs: Long): List<AppDto>? {
        val elapsed = clocks.elapsedMs()
        val retry = listsWithoutReply in 1..Config.APPS_QUICK_RETRIES
        if (!lookNow && !retry && elapsed - lastLookElapsedMs < Config.APPS_CHECK_MS) return null
        lookNow = false // before the list is read, so an app installed meanwhile asks for another look
        lastLookElapsedMs = elapsed
        val apps = env.installed().sortedBy { it.pkg }
            .map { Listed(it.pkg, it.system, it.installedAtMs?.let(IsoTime::format), it.installer) }
        // A list the server would ignore is not sent: its answer would look like any other, and
        // the list would count as delivered. The checklist says why instead.
        AppListRules.refusal(apps.map { it.pkg }, self)?.let { why ->
            onProblem("app list not sent: $why")
            return null
        }
        val sentAt = store.get(APPS_SENT_AT)?.toLongOrNull()
        val recent = sentAt != null && nowWallMs - sentAt in 0 until Config.APPS_RESEND_MS
        if (recent && fingerprint(apps) == store.get(APPS_FINGERPRINT)) return null
        // Labels are slow to read, and reading them cannot be interrupted. The server shows the
        // package for an app without one, so they are read only while the time lasts: a block
        // that comes too late is dropped whole, list and all.
        val labelsUntil = clocks.elapsedMs() + Config.LABELS_BUDGET_MS
        listsWithoutReply++
        return apps.map { (pkg, system, installedAt, installer) ->
            AppDto(pkg, if (clocks.elapsedMs() < labelsUntil) env.label(pkg) else null, system, installedAt, installer)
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
        const val KEEP_DND_ON = "keep_dnd_on"
        const val PROBLEM = "problem"

        /** What the fingerprint is made of: one app as it is sent, without its label. */
        data class Listed(val pkg: String, val system: Boolean, val installedAt: String?, val installer: String?)

        /**
         * Changes when an app comes or goes, when an install time changes (an app removed and
         * installed again), or when what is known of an installer changes. Labels are left out:
         * a new name alone goes with the daily list.
         */
        fun fingerprint(apps: List<Listed>): String =
            MessageDigest.getInstance("SHA-256")
                .digest(apps.joinToString("\n") { "${it.pkg}|${it.system}|${it.installedAt}|${it.installer}" }.toByteArray())
                .joinToString("") { "%02x".format(it) }
    }
}
