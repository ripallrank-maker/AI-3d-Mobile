package expo.modules.arscan

import android.Manifest
import android.app.Activity
import android.content.pm.PackageManager
import android.graphics.Color
import android.graphics.drawable.GradientDrawable
import android.media.Image
import android.opengl.GLES20
import android.opengl.GLSurfaceView
import android.os.Bundle
import android.view.Gravity
import android.view.WindowManager
import android.widget.Button
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.TextView
import com.google.ar.core.ArCoreApk
import com.google.ar.core.Config
import com.google.ar.core.Coordinates2d
import com.google.ar.core.Frame
import com.google.ar.core.Session
import com.google.ar.core.TrackingFailureReason
import com.google.ar.core.TrackingState
import com.google.ar.core.exceptions.CameraNotAvailableException
import com.google.ar.core.exceptions.NotYetAvailableException
import com.google.ar.core.exceptions.UnavailableDeviceNotCompatibleException
import com.google.ar.core.exceptions.UnavailableUserDeclinedInstallationException
import java.nio.ByteOrder
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean
import javax.microedition.khronos.egl.EGLConfig
import javax.microedition.khronos.opengles.GL10

/** The server simplifies further. This only keeps the upload within bounds. */
private const val MAX_TRIANGLES = 200_000
private const val CAMERA_REQUEST = 1

/** Shows the camera, measures depth while the person walks around, and leaves the mesh in ScanResult. */
class ScanActivity : Activity(), GLSurfaceView.Renderer {
  private lateinit var surface: GLSurfaceView
  private lateinit var hint: TextView
  private lateinit var done: Button
  private var session: Session? = null
  private var askedToInstall = false

  private val worker = Executors.newSingleThreadExecutor()
  private val busy = AtomicBoolean(false)
  /** Only the worker touches this. */
  private val volume = DepthVolume()
  @Volatile private var finishing = false

  // Only the GL thread touches these.
  private val painter = ScanPainter()
  private var resized = false
  private var width = 1
  private var height = 1
  private var lastDepth = 0L
  private var lastPose: FloatArray? = null
  private val poses = ArrayDeque<Pair<Long, FloatArray>>()
  @Volatile private var points = 0
  @Volatile private var full = false

  override fun onCreate(state: Bundle?) {
    super.onCreate(state)
    window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
    surface = GLSurfaceView(this).apply {
      preserveEGLContextOnPause = true
      setEGLContextClientVersion(2)
      setEGLConfigChooser(8, 8, 8, 8, 16, 0)
      setRenderer(this@ScanActivity)
    }
    hint = TextView(this).apply {
      setTextColor(Color.WHITE)
      textSize = 16f
      text = "Đang mở camera…"
    }
    done = button("Xong", 0xffff9d3d.toInt(), 0xff1b1207.toInt()) { complete() }.apply { isEnabled = false; alpha = 0.5f }
    val cancel = button("Huỷ", 0xff3a4050.toInt(), Color.WHITE) { finish() }
    val buttons = LinearLayout(this).apply {
      addView(cancel, LinearLayout.LayoutParams(0, dp(48), 1f).apply { marginEnd = dp(8) })
      addView(done, LinearLayout.LayoutParams(0, dp(48), 1f))
    }
    val panel = LinearLayout(this).apply {
      orientation = LinearLayout.VERTICAL
      setPadding(dp(16), dp(14), dp(16), dp(14))
      background = rounded(0xf01c1f27.toInt())
      addView(hint, LinearLayout.LayoutParams(-1, -2).apply { bottomMargin = dp(12) })
      addView(buttons)
    }
    val root = FrameLayout(this).apply {
      addView(surface)
      addView(panel, FrameLayout.LayoutParams(-1, -2, Gravity.BOTTOM).apply { setMargins(dp(12), 0, dp(12), dp(12)) })
      setOnApplyWindowInsetsListener { _, insets ->
        @Suppress("DEPRECATION")
        (panel.layoutParams as FrameLayout.LayoutParams).bottomMargin = dp(12) + insets.systemWindowInsetBottom
        panel.requestLayout()
        insets
      }
    }
    setContentView(root)
  }

  private fun dp(v: Int) = (v * resources.displayMetrics.density).toInt()
  private fun rounded(color: Int) = GradientDrawable().apply { setColor(color); cornerRadius = dp(14).toFloat() }
  private fun button(label: String, back: Int, front: Int, tap: () -> Unit) = Button(this).apply {
    text = label
    isAllCaps = false
    textSize = 16f
    background = rounded(back)
    setTextColor(front)
    setOnClickListener { tap() }
  }

  private fun fail(message: String) {
    ScanResult.error = message
    finish()
  }

  override fun onResume() {
    super.onResume()
    if (finishing) return
    if (checkSelfPermission(Manifest.permission.CAMERA) != PackageManager.PERMISSION_GRANTED) {
      requestPermissions(arrayOf(Manifest.permission.CAMERA), CAMERA_REQUEST)
      return
    }
    try {
      if (session == null) {
        // Leaves for the Play Store when needed; onResume runs again afterwards.
        if (ArCoreApk.getInstance().requestInstall(this, !askedToInstall) == ArCoreApk.InstallStatus.INSTALL_REQUESTED) {
          askedToInstall = true
          return
        }
        val made = Session(this)
        if (!made.isDepthModeSupported(Config.DepthMode.RAW_DEPTH_ONLY)) {
          made.close()
          return fail("Máy này có ARCore nhưng không đo được độ sâu. Hãy dùng cách chụp ảnh cho AI dựng lại.")
        }
        made.configure(Config(made).apply {
          depthMode = Config.DepthMode.RAW_DEPTH_ONLY
          focusMode = Config.FocusMode.AUTO
          lightEstimationMode = Config.LightEstimationMode.DISABLED
          planeFindingMode = Config.PlaneFindingMode.DISABLED
        })
        session = made
      }
      session?.resume()
      surface.onResume()
    } catch (e: UnavailableDeviceNotCompatibleException) {
      fail("Máy này không hỗ trợ ARCore. Hãy dùng cách chụp ảnh cho AI dựng lại.")
    } catch (e: UnavailableUserDeclinedInstallationException) {
      fail("Cần cài Google Play Services for AR để quét.")
    } catch (e: CameraNotAvailableException) {
      fail("Camera đang bận. Hãy đóng app khác đang dùng camera rồi thử lại.")
    } catch (e: Exception) {
      fail("Không mở được ARCore: ${e.message ?: e.javaClass.simpleName}")
    }
  }

  override fun onRequestPermissionsResult(code: Int, permissions: Array<out String>, results: IntArray) {
    // An empty result means the question was interrupted; onResume asks again.
    if (results.isNotEmpty() && results[0] != PackageManager.PERMISSION_GRANTED) {
      fail("Cần quyền dùng camera để quét. Bạn bật lại trong Cài đặt của máy.")
    }
  }

  override fun onPause() {
    super.onPause()
    surface.onPause()
    session?.pause()
  }

  override fun onDestroy() {
    worker.shutdown()
    session?.close()
    session = null
    super.onDestroy()
  }

  private fun complete() {
    if (finishing) return
    finishing = true
    done.isEnabled = false
    done.alpha = 0.5f
    hint.text = "Đang dựng lưới 3D…"
    worker.execute {
      try {
        val mesh = volume.mesh(MAX_TRIANGLES)
        if (mesh.triangles < 50) ScanResult.error = "Chưa đo được bề mặt nào đủ rõ. Hãy quét chậm hơn, ở nơi sáng hơn."
        else ScanResult.json = toJson(mesh)
      } catch (e: OutOfMemoryError) {
        ScanResult.error = "Cảnh quá lớn so với bộ nhớ máy. Hãy quét một phần nhỏ hơn."
      }
      runOnUiThread { finish() }
    }
  }

  override fun onSurfaceCreated(gl: GL10?, config: EGLConfig?) = painter.create()

  override fun onSurfaceChanged(gl: GL10?, w: Int, h: Int) {
    width = w
    height = h
    resized = true
    GLES20.glViewport(0, 0, w, h)
  }

  override fun onDrawFrame(gl: GL10?) {
    GLES20.glClear(GLES20.GL_COLOR_BUFFER_BIT or GLES20.GL_DEPTH_BUFFER_BIT)
    val session = session ?: return
    try {
      if (resized) {
        @Suppress("DEPRECATION")
        session.setDisplayGeometry(windowManager.defaultDisplay.rotation, width, height)
        resized = false
      }
      session.setCameraTextureName(painter.cameraTexture)
      val frame = session.update()
      painter.drawCamera(frame)
      val camera = frame.camera
      if (camera.trackingState == TrackingState.TRACKING) {
        painter.drawPoints(camera)
        val pose = FloatArray(16).also { camera.pose.toMatrix(it, 0) }
        poses.addLast(frame.timestamp to pose)
        if (poses.size > 60) poses.removeFirst()
        if (!finishing) measure(frame)
      }
      if (frame.timestamp / 500_000_000L != shownAt) {
        shownAt = frame.timestamp / 500_000_000L
        val text = advice(camera.trackingState, camera.trackingFailureReason)
        runOnUiThread {
          if (finishing) return@runOnUiThread
          hint.text = text
          done.isEnabled = points > 2000
          done.alpha = if (points > 2000) 1f else 0.5f
        }
      }
    } catch (e: CameraNotAvailableException) {
      runOnUiThread { fail("Mất kết nối với camera. Hãy thử lại.") }
    } catch (e: com.google.ar.core.exceptions.SessionPausedException) {
      // Between onPause of the activity and that of the surface.
    }
  }

  private var shownAt = 0L

  private fun advice(state: TrackingState, why: TrackingFailureReason) = when {
    state != TrackingState.TRACKING -> when (why) {
      TrackingFailureReason.INSUFFICIENT_LIGHT -> "Tối quá. Hãy bật thêm đèn."
      TrackingFailureReason.EXCESSIVE_MOTION -> "Nhanh quá. Hãy di chuyển chậm lại."
      TrackingFailureReason.INSUFFICIENT_FEATURES -> "Hãy hướng camera vào chỗ có nhiều chi tiết hơn."
      else -> "Di chuyển máy từ từ sang hai bên để bắt đầu."
    }
    full -> "Đã đầy bộ nhớ quét. Bấm Xong để dựng lưới."
    points < 2000 -> "Di chuyển chậm sang hai bên. Chỗ đã đo được phủ chấm cam."
    else -> "Đi chậm quanh cảnh, cách 0,5–3 m, để chấm cam phủ kín. Xong thì bấm Xong."
  }

  /** Hands a new depth picture to the worker, unless it is still busy or the phone has not moved. */
  private fun measure(frame: Frame) {
    if (busy.get()) return
    val depthFrame = try {
      frame.acquireRawDepthImage16Bits().use { depth ->
        // The same measurement is handed out again until there is a new one.
        if (depth.timestamp == lastDepth) return
        lastDepth = depth.timestamp
        // Depth can be a few frames old: use the place where the camera was then.
        val pose = poses.minByOrNull { kotlin.math.abs(it.first - depth.timestamp) }!!.second
        if (lastPose?.let { !moved(it, pose) } == true) return
        frame.acquireRawDepthConfidenceImage().use { confidence ->
          frame.acquireCameraImage().use { picture ->
            lastPose = pose
            read(frame, depth, confidence, picture, pose)
          }
        }
      }
    } catch (e: NotYetAvailableException) {
      return
    }
    busy.set(true)
    worker.execute {
      try {
        val fresh = volume.integrate(depthFrame)
        full = volume.full
        points += fresh.size / 3
        surface.queueEvent { painter.addPoints(fresh) }
      } finally {
        busy.set(false)
      }
    }
  }

  private fun read(frame: Frame, depth: Image, confidence: Image, picture: Image, pose: FloatArray): DepthFrame {
    val w = depth.width
    val h = depth.height
    val depths = ShortArray(w * h)
    val sure = ByteArray(w * h)
    val dp = depth.planes[0]
    val db = dp.buffer.order(ByteOrder.LITTLE_ENDIAN)
    val cp = confidence.planes[0]
    for (y in 0 until h) for (x in 0 until w) {
      depths[y * w + x] = db.getShort(y * dp.rowStride + x * dp.pixelStride)
      sure[y * w + x] = cp.buffer.get(y * cp.rowStride + x * cp.pixelStride)
    }

    // Depth lines up with the camera texture; the picture for the CPU can be cropped differently.
    val corners = FloatArray(6)
    frame.transformCoordinates2d(
      Coordinates2d.TEXTURE_NORMALIZED, floatArrayOf(0f, 0f, 1f, 0f, 0f, 1f),
      Coordinates2d.IMAGE_PIXELS, corners,
    )
    val (yp, up, vp) = picture.planes
    val colors = IntArray(w * h)
    for (y in 0 until h) for (x in 0 until w) {
      val s = (x + 0.5f) / w
      val t = (y + 0.5f) / h
      val px = (corners[0] + (corners[2] - corners[0]) * s + (corners[4] - corners[0]) * t).toInt().coerceIn(0, picture.width - 1)
      val py = (corners[1] + (corners[3] - corners[1]) * s + (corners[5] - corners[1]) * t).toInt().coerceIn(0, picture.height - 1)
      val luma = (yp.buffer.get(py * yp.rowStride + px * yp.pixelStride).toInt() and 0xff).toFloat()
      val u = (up.buffer.get(py / 2 * up.rowStride + px / 2 * up.pixelStride).toInt() and 0xff) - 128
      val v = (vp.buffer.get(py / 2 * vp.rowStride + px / 2 * vp.pixelStride).toInt() and 0xff) - 128
      val r = (luma + 1.402f * v).toInt().coerceIn(0, 255)
      val g = (luma - 0.344f * u - 0.714f * v).toInt().coerceIn(0, 255)
      val b = (luma + 1.772f * u).toInt().coerceIn(0, 255)
      colors[y * w + x] = (r shl 16) or (g shl 8) or b
    }

    val lens = frame.camera.textureIntrinsics
    val sx = w.toFloat() / lens.imageDimensions[0]
    val sy = h.toFloat() / lens.imageDimensions[1]
    return DepthFrame(
      w, h, depths, sure, colors,
      lens.focalLength[0] * sx, lens.focalLength[1] * sy,
      lens.principalPoint[0] * sx, lens.principalPoint[1] * sy,
      pose,
    )
  }
}

/** Millimetres are finer than the measurement, and keep the text short. */
internal fun toJson(mesh: ScanMesh) = buildString(mesh.indices.size * 8) {
  append("{\"positions\":[")
  mesh.positions.forEachIndexed { i, v ->
    if (i > 0) append(',')
    append(Math.round(v * 1000) / 1000.0)
  }
  append("],\"colors\":[")
  mesh.colors.forEachIndexed { i, v ->
    if (i > 0) append(',')
    append(v.toInt() and 0xff)
  }
  append("],\"indices\":[")
  mesh.indices.forEachIndexed { i, v ->
    if (i > 0) append(',')
    append(v)
  }
  append("]}")
}
