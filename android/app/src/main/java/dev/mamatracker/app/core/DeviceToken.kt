package dev.mamatracker.app.core

/** The 20-character device token typed in at setup (spec 5.7), checked as the backend checks it. */
object DeviceToken {
    private const val ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"

    fun normalize(raw: String): String = raw.filterNot { it.isWhitespace() }.uppercase()

    fun isPlausible(token: String): Boolean = token.length == 20 && token.all { it in ALPHABET }
}
