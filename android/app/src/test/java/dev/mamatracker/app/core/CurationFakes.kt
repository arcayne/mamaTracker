package dev.mamatracker.app.core

class FakeCurationEnv : CurationEnv {
    var apps = listOf(
        InstalledApp("dev.mamatracker.app", false, 1_790_000_000_000L),
        InstalledApp("com.example.chat", false, 1_700_000_000_000L),
        InstalledApp("com.android.dialer", true, 1_600_000_000_000L),
    )
    var looks = 0
    val labelsRead = mutableListOf<String>()
    var onLabel: () -> Unit = {}
    var dnd: Boolean? = true
    /** What a restore attempt turns Do Not Disturb into. Null: the attempt changes nothing. */
    var restoreGives: Boolean? = null
    val restoreAsked = mutableListOf<Boolean>()
    var granted = true
    var connected = true
    var rebinds = 0
    var rulesChanges = 0

    override fun installed(): List<InstalledApp> {
        looks++
        return apps
    }

    override fun label(pkg: String): String? {
        labelsRead += pkg
        onLabel()
        return if (pkg == "com.example.chat") "Chat" else null
    }

    override suspend fun dndOn(restore: Boolean): Boolean? {
        restoreAsked += restore
        if (restore && dnd == false) restoreGives?.let { dnd = it }
        return dnd
    }

    override fun accessGranted() = granted
    override fun listenerConnected() = connected
    override fun requestRebind() {
        rebinds++
    }

    override fun rulesChanged() {
        rulesChanges++
    }
}

/** For the uploader's tests: hands out a fixed block and records what comes back. */
class FakeCuration(var block: CurationDto = CurationDto(dndOn = true)) : CurationPort {
    var asked = 0
    var failing: Exception? = null
    var beforeBlock: suspend () -> Unit = {}
    val answers = mutableListOf<Pair<CurationDto, CurationAnswerDto?>>()
    var failingAnswer: Exception? = null
    val problems = mutableListOf<String>()
    var failingProblem: Exception? = null

    override suspend fun block(): CurationDto {
        asked++
        beforeBlock()
        failing?.let { throw it }
        return block
    }

    override fun onAnswer(sent: CurationDto, answer: CurationAnswerDto?) {
        failingAnswer?.let { throw it }
        answers += sent to answer
    }

    override fun onProblem(what: String) {
        failingProblem?.let { throw it }
        problems += what
    }
}
