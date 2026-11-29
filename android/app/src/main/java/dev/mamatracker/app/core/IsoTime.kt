package dev.mamatracker.app.core

import java.time.Instant
import java.time.ZoneOffset
import java.time.format.DateTimeFormatter

/** ISO 8601 in UTC with milliseconds, the form `validate.ts` accepts: `2026-11-09T14:32:05.000Z`. */
object IsoTime {
    private val FORMAT = DateTimeFormatter.ofPattern("yyyy-MM-dd'T'HH:mm:ss.SSS'Z'").withZone(ZoneOffset.UTC)

    fun format(epochMs: Long): String = FORMAT.format(Instant.ofEpochMilli(epochMs))
}
