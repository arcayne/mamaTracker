package dev.mamatracker.app.data

import android.content.Context
import androidx.room.Dao
import androidx.room.Database
import androidx.room.Entity
import androidx.room.Insert
import androidx.room.OnConflictStrategy
import androidx.room.PrimaryKey
import androidx.room.Query
import androidx.room.Room
import androidx.room.RoomDatabase

@Entity(tableName = "fixes")
data class FixRow(
    @PrimaryKey val id: String,
    val recordedAt: Long,
    val locationTime: Long,
    val lat: Double,
    val lon: Double,
    val accuracyM: Double?,
    val provider: String?,
    val fresh: Boolean,
    val batteryPct: Int?,
    val charging: Boolean?,
    val mode: String,
)

@Entity(tableName = "events")
data class EventRow(
    @PrimaryKey val id: String,
    val pressedAt: Long,
    val lat: Double?,
    val lon: Double?,
    val accuracyM: Double?,
    val locationTime: Long?,
    val accepted: Boolean,
)

@Dao
interface QueueDao {
    @Insert(onConflict = OnConflictStrategy.IGNORE)
    suspend fun insertFix(row: FixRow)

    @Insert(onConflict = OnConflictStrategy.IGNORE)
    suspend fun insertEvent(row: EventRow)

    @Query("SELECT * FROM fixes ORDER BY recordedAt, id LIMIT :limit")
    suspend fun oldestFixes(limit: Int): List<FixRow>

    @Query("DELETE FROM fixes WHERE id IN (:ids)")
    suspend fun deleteFixes(ids: List<String>)

    @Query("SELECT * FROM events ORDER BY pressedAt, id")
    suspend fun events(): List<EventRow>

    @Query("UPDATE events SET accepted = 1 WHERE id IN (:ids)")
    suspend fun markAccepted(ids: List<String>)

    @Query("DELETE FROM events WHERE id IN (:ids)")
    suspend fun deleteEvents(ids: List<String>)

    @Query("DELETE FROM fixes WHERE recordedAt < :cutoff")
    suspend fun dropFixesBefore(cutoff: Long)

    @Query("DELETE FROM events WHERE accepted = 1 AND pressedAt < :cutoff")
    suspend fun dropAcceptedEventsBefore(cutoff: Long)

    @Query("SELECT MAX(pressedAt) FROM events")
    suspend fun latestPress(): Long?
}

@Database(entities = [FixRow::class, EventRow::class], version = 1, exportSchema = false)
abstract class QueueDatabase : RoomDatabase() {
    abstract fun dao(): QueueDao

    companion object {
        fun open(context: Context): QueueDatabase =
            Room.databaseBuilder(context.applicationContext, QueueDatabase::class.java, "queue.db").build()
    }
}
