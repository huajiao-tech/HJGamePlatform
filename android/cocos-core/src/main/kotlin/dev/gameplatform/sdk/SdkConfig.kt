package dev.gameplatform.sdk

import dev.gameplatform.sdk.core.BuildConfig
import dev.gameplatform.sdk.internal.HttpCatalogProvider
import dev.gameplatform.sdk.internal.HttpGamePackageTransport
import dev.gameplatform.sdk.internal.PublicKeys
import java.security.PublicKey
import java.util.Collections

/** Immutable process configuration; no Activity, account identity or host HTTP client. */
class SdkConfig private constructor(builder: Values) {
    val cacheQuotaBytes = builder.quota
    val trustedCatalogKeys: Map<String, PublicKey> by lazy { Collections.unmodifiableMap(LinkedHashMap(builder.keys)) }
    val catalogProvider: CatalogProvider = builder.provider ?: HttpCatalogProvider()
    val packageTransport: GamePackageTransport = builder.transport ?: HttpGamePackageTransport()
    val loadingViewFactory = builder.loading
    val credentialProvider = builder.credential
    val telemetrySink = builder.telemetry ?: TelemetrySink.NONE

    init {
        require(cacheQuotaBytes >= 64L * 1024 * 1024) { "cache quota is too small" }
    }

    private class Values {
        var quota = DEFAULT_CACHE_BYTES
        val keys by lazy { mapOf(BuildConfig.CATALOG_KEY_ID to PublicKeys.parseP256(BuildConfig.CATALOG_PUBLIC_KEY)) }
        var provider: CatalogProvider? = null
        var transport: GamePackageTransport? = null
        var loading: LoadingViewFactory? = null
        var credential: CredentialProvider? = null
        var telemetry: TelemetrySink? = null
    }

    class Builder {
        private val values = Values()

        fun cacheQuotaBytes(value: Long) = apply { values.quota = value }
        fun catalogProvider(value: CatalogProvider?) = apply { values.provider = value }
        fun packageTransport(value: GamePackageTransport?) = apply { values.transport = value }
        fun loadingViewFactory(value: LoadingViewFactory?) = apply { values.loading = value }
        fun credentialProvider(value: CredentialProvider?) = apply { values.credential = value }
        fun telemetrySink(value: TelemetrySink?) = apply { values.telemetry = value }
        fun build() = SdkConfig(values)
    }

    companion object {
        const val DEFAULT_CACHE_BYTES = 256L * 1024 * 1024
    }
}
