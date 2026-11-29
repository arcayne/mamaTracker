package dev.mamatracker.app.platform

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import androidx.core.content.edit
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

interface TokenStore {
    fun get(): String?
    fun save(token: String)
}

/** The device token, encrypted with an AES-GCM key that never leaves the Android Keystore (spec 11). */
class KeystoreTokenStore(context: Context) : TokenStore {
    private val prefs = context.getSharedPreferences("token", Context.MODE_PRIVATE)
    @Volatile private var cached: String? = null

    @Synchronized
    override fun get(): String? {
        cached?.let { return it }
        val iv = prefs.getString("iv", null) ?: return null
        val ct = prefs.getString("ct", null) ?: return null
        return try {
            val key = loadKey() ?: return null // a read never creates or replaces the key
            val c = Cipher.getInstance(TRANSFORMATION)
            c.init(Cipher.DECRYPT_MODE, key, GCMParameterSpec(128, Base64.decode(iv, Base64.NO_WRAP)))
            String(c.doFinal(Base64.decode(ct, Base64.NO_WRAP)), Charsets.UTF_8).also { cached = it }
        } catch (e: Exception) {
            null // a lost key reads as "no token": setup row 1 shows not done
        }
    }

    @Synchronized
    override fun save(token: String) {
        val c = Cipher.getInstance(TRANSFORMATION)
        c.init(Cipher.ENCRYPT_MODE, getOrCreateKey())
        val ct = c.doFinal(token.toByteArray(Charsets.UTF_8))
        prefs.edit(commit = true) {
            putString("iv", Base64.encodeToString(c.iv, Base64.NO_WRAP))
            putString("ct", Base64.encodeToString(ct, Base64.NO_WRAP))
        }
        cached = token
    }

    private fun loadKey(): SecretKey? =
        KeyStore.getInstance("AndroidKeyStore").apply { load(null) }.getKey(ALIAS, null) as? SecretKey

    private fun getOrCreateKey(): SecretKey {
        loadKey()?.let { return it }
        val gen = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore")
        gen.init(
            KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .build(),
        )
        return gen.generateKey()
    }

    private companion object {
        const val ALIAS = "mamatracker.device_token"
        const val TRANSFORMATION = "AES/GCM/NoPadding"
    }
}
