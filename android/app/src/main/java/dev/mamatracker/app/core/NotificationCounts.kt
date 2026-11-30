package dev.mamatracker.app.core

import kotlinx.serialization.builtins.MapSerializer
import kotlinx.serialization.builtins.serializer
import kotlinx.serialization.json.Json
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId

/** A few strings that must survive a restart. The platform keeps them in preferences. */
interface KeyValueStore {
    fun get(key: String): String?
    fun put(key: String, value: String?)
}

/**
 * How many notifications each app has posted on each of the phone's local days. Only today and
 * yesterday are kept: those are the two totals every check-in carries, and the server keeps
 * the larger value it has seen (curation contract, `notification_counts`).
 */
class NotificationCounts(private val store: KeyValueStore, private val zone: () -> ZoneId = ZoneId::systemDefault) {
    /** Day, then package, then count. */
    private val days: MutableMap<String, MutableMap<String, Int>> = load()

    @Synchronized
    fun add(pkg: String, wallMs: Long) {
        val today = keep(wallMs)
        val counts = days.getOrPut(today.toString()) { mutableMapOf() }
        counts[pkg] = ((counts[pkg] ?: 0) + 1).coerceAtMost(MAX_COUNT)
        save()
    }

    /** Today's and yesterday's totals. */
    @Synchronized
    fun rows(wallMs: Long): List<CountDto> {
        keep(wallMs)
        return days.toSortedMap().flatMap { (day, counts) ->
            counts.toSortedMap().map { (pkg, count) -> CountDto(pkg, day, count) }
        }
    }

    /** Drops every day but today and yesterday, and returns today. */
    private fun keep(wallMs: Long): LocalDate {
        val today = Instant.ofEpochMilli(wallMs).atZone(zone()).toLocalDate()
        val kept = setOf(today.toString(), today.minusDays(1).toString())
        if (days.keys.retainAll(kept)) save()
        return today
    }

    private fun save() = store.put(KEY, Json.encodeToString(FORM, days))

    private fun load(): MutableMap<String, MutableMap<String, Int>> =
        try {
            store.get(KEY)?.let { Json.decodeFromString(FORM, it) }.orEmpty()
                .mapValuesTo(mutableMapOf()) { it.value.toMutableMap() }
        } catch (e: Exception) {
            mutableMapOf() // unreadable: the totals start again, and the server keeps the larger ones it has
        }

    private companion object {
        const val KEY = "counts"
        /** The server refuses a larger count (`_shared/curation.ts`). */
        const val MAX_COUNT = 1_000_000
        val FORM = MapSerializer(String.serializer(), MapSerializer(String.serializer(), Int.serializer()))
    }
}
