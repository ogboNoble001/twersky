package com.twersky.alarm.network

import com.google.gson.annotations.SerializedName
import retrofit2.Response
import retrofit2.Retrofit
import retrofit2.converter.gson.GsonConverterFactory
import retrofit2.http.Body
import retrofit2.http.GET
import retrofit2.http.Header
import retrofit2.http.POST
import retrofit2.http.Path

data class RegisterDeviceRequest(
    @SerializedName("phone_number") val phoneNumber: String,
    @SerializedName("fcm_token") val fcmToken: String,
    @SerializedName("role") val role: String
)

data class AckDeliveryRequest(
    val channel: String
)

data class SessionActionRequest(
    val action: String,
    @SerializedName("snooze_minutes") val snoozeMinutes: Int? = null
)

data class PendingBridgeSms(
    val id: String,
    @SerializedName("to_phone") val recipientPhone: String,
    @SerializedName("sms_body") val body: String
)

data class PendingBridgeSmsResponse(
    val success: Boolean = false,
    val pending: List<PendingBridgeSms> = emptyList()
)

interface TwerskyApi {
    @POST("api/impromptu/register")
    suspend fun registerDevice(
        @Header("X-Impromptu-Key") apiKey: String,
        @Body body: RegisterDeviceRequest
    ): Response<Unit>

    @POST("api/impromptu/{sessionId}/ack-delivery")
    suspend fun ackDelivery(
        @Header("X-Impromptu-Key") apiKey: String,
        @Path("sessionId") sessionId: String,
        @Body body: AckDeliveryRequest
    ): Response<Unit>

    @POST("api/impromptu/{sessionId}/action")
    suspend fun sendAction(
        @Header("X-Impromptu-Key") apiKey: String,
        @Path("sessionId") sessionId: String,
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
