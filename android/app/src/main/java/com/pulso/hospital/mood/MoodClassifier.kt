package com.pulso.hospital.mood

import android.graphics.Bitmap
import com.google.mlkit.vision.common.InputImage
import com.google.mlkit.vision.face.Face
import com.google.mlkit.vision.face.FaceDetection
import com.google.mlkit.vision.face.FaceDetectorOptions
import com.google.mlkit.vision.face.FaceLandmark
import com.pulso.hospital.data.MoodCategory
import com.pulso.hospital.data.MoodResult
import kotlin.math.abs
import kotlin.math.max
import kotlin.math.min

/**
 * Lightweight on-device experimental facial expression classifier powered by bundled ML Kit
 * Face Detection. Zero images or videos are saved or uploaded — only the coarse experimental
 * category and confidence score are emitted when authorized.
 *
 * NOT a psychological diagnosis or emotional-state determination.
 */
class MoodClassifier {
    private val detector = FaceDetection.getClient(
        FaceDetectorOptions.Builder()
            .setPerformanceMode(FaceDetectorOptions.PERFORMANCE_MODE_FAST)
            .setLandmarkMode(FaceDetectorOptions.LANDMARK_MODE_ALL)
            .setClassificationMode(FaceDetectorOptions.CLASSIFICATION_MODE_ALL)
            .setMinFaceSize(0.18f)
            .build()
    )

    @Volatile
    private var busy = false

    fun classifyAsync(bitmap: Bitmap, rotationDegrees: Int, onResult: (MoodResult?) -> Unit) {
        if (busy) return
        busy = true
        val image = InputImage.fromBitmap(bitmap, rotationDegrees)
        detector.process(image)
            .addOnSuccessListener { faces ->
                val primary = faces.maxByOrNull { it.boundingBox.width() * it.boundingBox.height() }
                onResult(primary?.let { mapFaceToExpression(it) })
            }
            .addOnFailureListener {
                onResult(null)
            }
            .addOnCompleteListener {
                busy = false
            }
    }

    private fun mapFaceToExpression(face: Face): MoodResult {
        val smile = face.smilingProbability ?: -1f
        val leftEye = face.leftEyeOpenProbability ?: -1f
        val rightEye = face.rightEyeOpenProbability ?: -1f
        val eyeOpen = if (leftEye >= 0f && rightEye >= 0f) (leftEye + rightEye) / 2f else -1f

        val mouthLeft = face.getLandmark(FaceLandmark.MOUTH_LEFT)?.position
        val mouthRight = face.getLandmark(FaceLandmark.MOUTH_RIGHT)?.position
        val mouthBottom = face.getLandmark(FaceLandmark.MOUTH_BOTTOM)?.position
        val mouthDroop = if (mouthLeft != null && mouthRight != null && mouthBottom != null) {
            val midY = (mouthLeft.y + mouthRight.y) / 2f
            val width = max(1f, abs(mouthRight.x - mouthLeft.x))
            (mouthBottom.y - midY) / width
        } else 0.16f

        val tilt = abs(face.headEulerAngleX)

        val (category, conf) = when {
            smile >= 0.62f -> MoodCategory.HAPPY to min(0.95f, 0.55f + smile * 0.4f)
            eyeOpen >= 0.92f && mouthDroop > 0.25f && smile < 0.35f ->
                MoodCategory.SURPRISED to min(0.88f, 0.50f + (eyeOpen - 0.5f) * 0.55f)
            smile in 0f..0.12f && eyeOpen in 0f..0.55f && mouthDroop < 0.17f ->
                MoodCategory.ANGRY to 0.56f
            smile in 0f..0.16f && (mouthDroop < 0.13f || tilt > 10f) ->
                MoodCategory.SAD to 0.54f
            else -> MoodCategory.NEUTRAL to max(0.45f, 0.80f - abs(smile - 0.25f) * 0.5f)
        }

        return MoodResult(
            category = category,
            confidence = conf,
            timestampMs = System.currentTimeMillis(),
            faceDetected = true
        )
    }

    fun close() {
        try { detector.close() } catch (_: Exception) {}
    }
}
