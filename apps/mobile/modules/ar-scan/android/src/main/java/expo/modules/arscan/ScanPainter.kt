package expo.modules.arscan

import android.opengl.GLES11Ext
import android.opengl.GLES20
import android.opengl.Matrix
import com.google.ar.core.Camera
import com.google.ar.core.Coordinates2d
import com.google.ar.core.Frame
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.nio.FloatBuffer

private const val MAX_POINTS = 150_000

/** Draws the camera picture and, over it, a dot on everything measured so far. GL thread only. */
internal class ScanPainter {
  var cameraTexture = 0
    private set
  private var cameraProgram = 0
  private var pointProgram = 0
  private var pointBuffer = 0
  private var points = 0
  private val corners = floats(8).apply { put(floatArrayOf(-1f, -1f, 1f, -1f, -1f, 1f, 1f, 1f)).rewind() }
  private val textureCorners = floats(8)

  fun create() {
    val ids = IntArray(1)
    GLES20.glGenTextures(1, ids, 0)
    cameraTexture = ids[0]
    GLES20.glBindTexture(GLES11Ext.GL_TEXTURE_EXTERNAL_OES, cameraTexture)
    for ((name, value) in listOf(
      GLES20.GL_TEXTURE_WRAP_S to GLES20.GL_CLAMP_TO_EDGE,
      GLES20.GL_TEXTURE_WRAP_T to GLES20.GL_CLAMP_TO_EDGE,
      GLES20.GL_TEXTURE_MIN_FILTER to GLES20.GL_LINEAR,
      GLES20.GL_TEXTURE_MAG_FILTER to GLES20.GL_LINEAR,
    )) GLES20.glTexParameteri(GLES11Ext.GL_TEXTURE_EXTERNAL_OES, name, value)
    GLES20.glGenBuffers(1, ids, 0)
    pointBuffer = ids[0]
    points = 0
    GLES20.glBindBuffer(GLES20.GL_ARRAY_BUFFER, pointBuffer)
    GLES20.glBufferData(GLES20.GL_ARRAY_BUFFER, MAX_POINTS * 12, null, GLES20.GL_DYNAMIC_DRAW)
    GLES20.glBindBuffer(GLES20.GL_ARRAY_BUFFER, 0)

    cameraProgram = program(
      "attribute vec4 at; attribute vec2 uv; varying vec2 v; void main() { gl_Position = at; v = uv; }",
      "#extension GL_OES_EGL_image_external : require\n" +
        "precision mediump float; varying vec2 v; uniform samplerExternalOES picture; void main() { gl_FragColor = texture2D(picture, v); }",
    )
    pointProgram = program(
      "uniform mat4 view; attribute vec4 at; void main() { gl_Position = view * at; gl_PointSize = clamp(18.0 / gl_Position.w, 3.0, 14.0); }",
      "precision mediump float; void main() { gl_FragColor = vec4(1.0, 0.62, 0.24, 0.6); }",
    )
  }

  fun drawCamera(frame: Frame) {
    corners.rewind()
    textureCorners.rewind()
    frame.transformCoordinates2d(
      Coordinates2d.OPENGL_NORMALIZED_DEVICE_COORDINATES, corners,
      Coordinates2d.TEXTURE_NORMALIZED, textureCorners,
    )
    GLES20.glDisable(GLES20.GL_DEPTH_TEST)
    GLES20.glDisable(GLES20.GL_BLEND)
    GLES20.glUseProgram(cameraProgram)
    GLES20.glActiveTexture(GLES20.GL_TEXTURE0)
    GLES20.glBindTexture(GLES11Ext.GL_TEXTURE_EXTERNAL_OES, cameraTexture)
    val at = GLES20.glGetAttribLocation(cameraProgram, "at")
    val uv = GLES20.glGetAttribLocation(cameraProgram, "uv")
    corners.rewind()
    textureCorners.rewind()
    GLES20.glVertexAttribPointer(at, 2, GLES20.GL_FLOAT, false, 0, corners)
    GLES20.glVertexAttribPointer(uv, 2, GLES20.GL_FLOAT, false, 0, textureCorners)
    GLES20.glEnableVertexAttribArray(at)
    GLES20.glEnableVertexAttribArray(uv)
    GLES20.glDrawArrays(GLES20.GL_TRIANGLE_STRIP, 0, 4)
    GLES20.glDisableVertexAttribArray(at)
    GLES20.glDisableVertexAttribArray(uv)
  }

  fun addPoints(fresh: FloatArray) {
    val count = minOf(fresh.size / 3, MAX_POINTS - points)
    if (count <= 0) return
    val data = floats(count * 3).apply { put(fresh, 0, count * 3).rewind() }
    GLES20.glBindBuffer(GLES20.GL_ARRAY_BUFFER, pointBuffer)
    GLES20.glBufferSubData(GLES20.GL_ARRAY_BUFFER, points * 12, count * 12, data)
    GLES20.glBindBuffer(GLES20.GL_ARRAY_BUFFER, 0)
    points += count
  }

  fun drawPoints(camera: Camera) {
    if (points == 0) return
    val view = FloatArray(16)
    val projection = FloatArray(16)
    val both = FloatArray(16)
    camera.getViewMatrix(view, 0)
    camera.getProjectionMatrix(projection, 0, 0.1f, 50f)
    Matrix.multiplyMM(both, 0, projection, 0, view, 0)
    GLES20.glEnable(GLES20.GL_BLEND)
    GLES20.glBlendFunc(GLES20.GL_SRC_ALPHA, GLES20.GL_ONE_MINUS_SRC_ALPHA)
    GLES20.glUseProgram(pointProgram)
    GLES20.glUniformMatrix4fv(GLES20.glGetUniformLocation(pointProgram, "view"), 1, false, both, 0)
    val at = GLES20.glGetAttribLocation(pointProgram, "at")
    GLES20.glBindBuffer(GLES20.GL_ARRAY_BUFFER, pointBuffer)
    GLES20.glVertexAttribPointer(at, 3, GLES20.GL_FLOAT, false, 0, 0)
    GLES20.glEnableVertexAttribArray(at)
    GLES20.glDrawArrays(GLES20.GL_POINTS, 0, points)
    GLES20.glDisableVertexAttribArray(at)
    GLES20.glBindBuffer(GLES20.GL_ARRAY_BUFFER, 0)
  }

  private fun floats(n: Int): FloatBuffer = ByteBuffer.allocateDirect(n * 4).order(ByteOrder.nativeOrder()).asFloatBuffer()

  private fun program(vertex: String, fragment: String): Int {
    val id = GLES20.glCreateProgram()
    for ((type, source) in listOf(GLES20.GL_VERTEX_SHADER to vertex, GLES20.GL_FRAGMENT_SHADER to fragment)) {
      val shader = GLES20.glCreateShader(type)
      GLES20.glShaderSource(shader, source)
      GLES20.glCompileShader(shader)
      GLES20.glAttachShader(id, shader)
    }
    GLES20.glLinkProgram(id)
    val ok = IntArray(1)
    GLES20.glGetProgramiv(id, GLES20.GL_LINK_STATUS, ok, 0)
    check(ok[0] != 0) { "Shader: ${GLES20.glGetProgramInfoLog(id)}" }
    return id
  }
}
