package com.twersky.alarm.network

import retrofit2.Response
import retrofit2.Retrofit
import retrofit2.converter.gson.GsonConverterFactory
import retrofit2.http.Body
import retrofit2.http.GET
import retrofit2.http.Header
import retrofit2.http.POST
import retrofit2.http.Path

data class RegisterDeviceRequest(
    val phoneNumber: String,
    val fcmToken: String,
    val isBridgeDevice: Boolean = false
)

data class AckDeliveryRequest(
    val sessionId: String,
    val channel: String
)

data class SessionActionRequest(
    val sessionId: String,
    val action: String,
    val snoozeMinutes: Int? = null
)

data class PendingBridgeSms(
    val id: String,
    val recipientPhone: String,
    val body: String
)

data class PendingBridgeSmsResponse(
    val messages: List<PendingBridgeSms> = emptyList()
)

interface TwerskyApi {
    @POST("api/impromptu/devices/register")
    suspend fun registerDevice(
        @Header("X-Impromptu-Key") apiKey: String,
        @Body body: RegisterDeviceRequest
    ): Response<Unit>

    @POST("api/impromptu/ack")
    suspend fun ackDelivery(
        @Header("X-Impromptu-Key") apiKey: String,
        @Body body: AckDeliveryRequest
    ): Response<Unit>

    @POST("api/impromptu/action")
    suspend fun sendAction(
        @Header("X-Impromptu-Key") apiKey: String,
        @Body body: SessionActionRequest
    ): Response<Unit>

    @GET("api/impromptu/bridge/pending")
    suspend fun getPendingBridgeSms(
        @Header("X-Impromptu-Key") apiKey: String
    ): Response<PendingBridgeSmsResponse>

    @POST("api/impromptu/bridge/{id}/sent")
    suspend fun markBridgeSmsSent(
        @Header("X-Impromptu-Key") apiKey: String,
        @Path("id") id: String
    ): Response<Unit>

    companion object {
        fun create(baseUrl: String): TwerskyApi {
            val normalized = if (baseUrl.endsWith("/")) baseUrl else "$baseUrl/"
            return Retrofit.Builder()
                .baseUrl(normalized)
                .addConverterFactory(GsonConverterFactory.create())
                .build()
                .create(TwerskyApi::class.java)
        }
    }
}
