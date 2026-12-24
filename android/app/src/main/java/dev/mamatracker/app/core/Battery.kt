package dev.mamatracker.app.core

/** What a battery reading means for the pace of the ticks (low-battery design 5.1). */
enum class BatteryBand { NORMAL, LOW, VERY_LOW }

/**
 * Low only when the phone says both that the level is low and that it is not charging. When either of
 * the two is unknown the band is NORMAL.
 */
fun batteryBand(levelPct: Int?, charging: Boolean?): BatteryBand = when {
    levelPct == null || charging != false -> BatteryBand.NORMAL
    levelPct <= Config.VERY_LOW_BATTERY_PCT -> BatteryBand.VERY_LOW
    levelPct <= Config.LOW_BATTERY_PCT -> BatteryBand.LOW
    else -> BatteryBand.NORMAL
}

/** The time from one tick to the next in this band (low-battery design 5.2). */
fun cadenceMs(band: BatteryBand): Long =
    if (band == BatteryBand.NORMAL) Config.NORMAL_INTERVAL_MS else Config.LOW_INTERVAL_MS

/** For a path that must go on whatever happens: a reading that fails counts as NORMAL. */
fun bandOrNormal(read: () -> BatteryBand): BatteryBand = runCatching(read).getOrDefault(BatteryBand.NORMAL)

/**
 * The delay to arm the alarm by outside a tick: in `AlarmReceiver`, before it starts the tick, and in
 * the service when it leaves live mode (low-battery design 5.2). It never throws, so a battery that
 * cannot be read never ends the alarm chain. The retry and the re-check belong to the ticks:
 * [TickSchedule] is not asked, so nothing here can use them up.
 */
fun freshCadenceMs(read: () -> BatteryBand): Long = cadenceMs(bandOrNormal(read))
