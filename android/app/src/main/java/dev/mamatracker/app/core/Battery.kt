package dev.mamatracker.app.core

/** What a battery reading means for the pace of the ticks (low-battery design 5.1). */
enum class BatteryBand { NORMAL, LOW, VERY_LOW }

/**
 * By the level alone; a level that is unknown is NORMAL. Whether the phone is charging is left out
 * on purpose. The battery says "charging" the moment a charger makes contact, also one that loses it
 * again or is too weak to hold the level, and one such reading must not bring back the hourly pace
 * while the level is still low (low-battery design 2). The charging state goes to the server with
 * every status, and only the server's alert uses it.
 */
fun batteryBand(levelPct: Int?): BatteryBand = when {
    levelPct == null -> BatteryBand.NORMAL
    levelPct <= Config.VERY_LOW_BATTERY_PCT -> BatteryBand.VERY_LOW
    levelPct <= Config.LOW_BATTERY_PCT -> BatteryBand.LOW
    else -> BatteryBand.NORMAL
}

// Android's BATTERY_STATUS_* values. core/ holds no Android code, so they are written out here;
// a test in platform/ holds them against Android's own names.
private const val STATUS_CHARGING = 2
private const val STATUS_DISCHARGING = 3
private const val STATUS_NOT_CHARGING = 4
private const val STATUS_FULL = 5

/**
 * What the battery itself says about charging, from Android's battery status: true (charging,
 * full), false (discharging, on a charger but taking no charge) or null when it says nothing.
 *
 * The battery's own status changes the moment a charger is connected. Android's `isCharging` does
 * not: below 90% Android 14 waits until the level has risen and then up to 15 minutes more, so a
 * phone just put on its charger would still read as not charging (low-battery design 2).
 */
fun chargingFromStatus(status: Int?): Boolean? = when (status) {
    STATUS_CHARGING, STATUS_FULL -> true
    STATUS_DISCHARGING, STATUS_NOT_CHARGING -> false
    else -> null
}

/**
 * Whether the phone is charging, from the first of Android's answers that says anything
 * (low-battery design 5.1). [statuses] are readings of the battery's status, asked in turn.
 * [androidsOwn] is Android's "is charging", which follows a charger late and is asked only when
 * no status says anything. A reading that throws says nothing, so this never throws: the status
 * that carries the result goes with every upload. Null when nothing could be read.
 */
fun chargingFrom(statuses: List<() -> Int?>, androidsOwn: () -> Boolean): Boolean? {
    for (status in statuses) {
        chargingFromStatus(orNothing(status))?.let { return it }
    }
    return orNothing(androidsOwn)
}

private fun <T> orNothing(read: () -> T?): T? =
    try {
        read()
    } catch (e: Exception) {
        null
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
