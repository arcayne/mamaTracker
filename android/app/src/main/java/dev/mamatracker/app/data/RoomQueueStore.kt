package dev.mamatracker.app.data

import dev.mamatracker.app.core.Config
import dev.mamatracker.app.core.QueueStore
import dev.mamatracker.app.core.QueuedEvent
import dev.mamatracker.app.core.QueuedFix

class RoomQueueStore(private val dao: QueueDao) : QueueStore {
    override suspend fun addFix(fix: QueuedFix) = dao.insertFix(
        FixRow(fix.id, fix.recordedAtWallMs, fix.locationTimeWallMs, fix.lat, fix.lon, fix.accuracyM, fix.provider,
            fix.fresh, fix.batteryPct, fix.charging, fix.mode),
    )

    override suspend fun addEvent(event: QueuedEvent) = dao.insertEvent(
        EventRow(event.id, event.pressedAtWallMs, event.lat, event.lon, event.accuracyM, event.locationTimeWallMs, event.accepted),
    )

    override suspend fun oldestFixes(limit: Int) = dao.oldestFixes(limit).map {
        QueuedFix(it.id, it.recordedAt, it.locationTime, it.lat, it.lon, it.accuracyM, it.provider, it.fresh,
            it.batteryPct, it.charging, it.mode)
    }

    override suspend fun deleteFixes(ids: Collection<String>) {
        if (ids.isNotEmpty()) dao.deleteFixes(ids.toList())
    }

    override suspend fun events() = dao.events().map {
        QueuedEvent(it.id, it.pressedAt, it.lat, it.lon, it.accuracyM, it.locationTime, it.accepted)
    }

    override suspend fun markEventsAccepted(ids: Collection<String>) {
        if (ids.isNotEmpty()) dao.markAccepted(ids.toList())
    }

    override suspend fun deleteEvents(ids: Collection<String>) {
        if (ids.isNotEmpty()) dao.deleteEvents(ids.toList())
    }

    override suspend fun dropExpired(nowWallMs: Long) {
        dao.dropFixesBefore(nowWallMs - Config.FIX_RETENTION_MS)
        dao.dropAcceptedEventsBefore(nowWallMs - Config.SOS_ACCEPTED_KEEP_MS)
    }

    override suspend fun latestEventPressWallMs(): Long? = dao.latestPress()
}
