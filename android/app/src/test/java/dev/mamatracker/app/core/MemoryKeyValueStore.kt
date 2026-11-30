package dev.mamatracker.app.core

class MemoryKeyValueStore : KeyValueStore {
    val values = mutableMapOf<String, String>()
    var writes = 0

    override fun get(key: String) = values[key]
    override fun put(key: String, value: String?) {
        writes++
        if (value == null) values.remove(key) else values[key] = value
    }
}
