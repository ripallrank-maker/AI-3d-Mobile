package expo.modules.arscan

import java.util.Random
import kotlin.math.abs
import kotlin.math.cos
import kotlin.math.hypot
import kotlin.math.sin
import kotlin.math.sqrt
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/** Scans a made-up room: a 4 x 4 m floor and walls 2.5 m high, with a red ball of 0.4 m in the middle. */
class DepthVolumeTest {
  private val w = 160
  private val h = 120
  private val focal = 120f
  private val ball = floatArrayOf(0f, 0.4f, 0f)

  /** Distance along a unit ray to the first surface, and its colour. */
  private fun hit(o: FloatArray, d: FloatArray): Pair<Float, Int> {
    var best = Float.MAX_VALUE to 0
    fun offer(t: Float, color: Int) {
      if (t > 0.01f && t < best.first) best = t to color
    }
    offer(-o[1] / d[1], 0x808080)
    for (axis in intArrayOf(0, 2)) for (wall in floatArrayOf(-2f, 2f)) offer((wall - o[axis]) / d[axis], 0x3060c0)
    val (x, y, z) = Triple(o[0] - ball[0], o[1] - ball[1], o[2] - ball[2])
    val b = x * d[0] + y * d[1] + z * d[2]
    val root = b * b - (x * x + y * y + z * z - 0.16f)
    if (root > 0) offer(-b - sqrt(root), 0xd02020)
    return best
  }

  private fun look(from: FloatArray, yaw: Float, pitch: Float, random: Random): DepthFrame {
    // Columns: right, up, backwards.
    val back = floatArrayOf(sin(yaw) * cos(pitch), sin(pitch), cos(yaw) * cos(pitch))
    val right = floatArrayOf(cos(yaw), 0f, -sin(yaw))
    val up = floatArrayOf(back[1] * right[2] - back[2] * right[1], back[2] * right[0] - back[0] * right[2], back[0] * right[1] - back[1] * right[0])
    val pose = floatArrayOf(right[0], right[1], right[2], 0f, up[0], up[1], up[2], 0f, back[0], back[1], back[2], 0f, from[0], from[1], from[2], 1f)
    val depth = ShortArray(w * h)
    val color = IntArray(w * h)
    for (v in 0 until h) for (u in 0 until w) {
      val a = (u + 0.5f - w / 2f) / focal
      val b = (h / 2f - v - 0.5f) / focal
      val length = sqrt(a * a + b * b + 1)
      val d = FloatArray(3) { (right[it] * a + up[it] * b - back[it]) / length }
      val (t, c) = hit(from, d)
      val z = t / length
      // One percent of noise, as a real phone has at the least.
      depth[v * w + u] = (z * (1 + 0.01f * random.nextGaussian().toFloat()) * 1000).toInt().coerceIn(0, 65535).toShort()
      color[v * w + u] = c
    }
    return DepthFrame(w, h, depth, ByteArray(w * h) { -1 }, color, focal, focal, w / 2f, h / 2f, pose)
  }

  private fun scan(): DepthVolume {
    val volume = DepthVolume()
    val random = Random(1)
    // Once around the ball looking in, then once looking out at the walls.
    for (i in 0 until 48) {
      val yaw = (i * Math.PI / 24).toFloat()
      volume.integrate(look(floatArrayOf(1.5f * sin(yaw), 1.4f, 1.5f * cos(yaw)), yaw, 0.6f, random))
      volume.integrate(look(floatArrayOf(sin(yaw), 1.4f, cos(yaw)), yaw + Math.PI.toFloat(), 0.1f, random))
    }
    return volume
  }

  @Test
  fun rebuildsARoomInPlaceAndColour() {
    val mesh = scan().mesh(200_000)
    assertTrue("${mesh.triangles} triangles", mesh.triangles in 5_000..200_000)
    var off = 0
    var red = 0
    var wrongColour = 0
    val count = mesh.positions.size / 3
    for (i in 0 until count) {
      val (x, y, z) = Triple(mesh.positions[i * 3], mesh.positions[i * 3 + 1], mesh.positions[i * 3 + 2])
      val toBall = abs(sqrt((x - ball[0]) * (x - ball[0]) + (y - ball[1]) * (y - ball[1]) + (z - ball[2]) * (z - ball[2])) - 0.4f)
      val toRoom = minOf(abs(y), 2f - abs(x), 2f - abs(z)).let { abs(it) }
      if (minOf(toBall, toRoom) > 0.05f) off++
      if (toBall < 0.03f && y > 0.2f) {
        red++
        if ((mesh.colors[i * 3].toInt() and 0xff) < 150) wrongColour++
      }
    }
    assertTrue("$off of $count vertices are more than 5 cm off", off < count * 0.03)
    assertTrue("$red vertices on the ball, $wrongColour not red", red > 100 && wrongColour < red * 0.1)
  }

  @Test
  fun facesLookAtTheCamera() {
    val mesh = scan().mesh(200_000)
    // By area: noise around a flat floor also leaves slivers with next to none.
    var up = 0f
    var floor = 0f
    for (i in mesh.indices.indices step 3) {
      val p = Array(3) { c -> FloatArray(3) { mesh.positions[mesh.indices[i + c] * 3 + it] } }
      if (p.any { abs(it[1]) > 0.05f || hypot(it[0], it[2]) < 0.6f || abs(it[0]) > 1.8f || abs(it[2]) > 1.8f }) continue
      val ny = (p[1][2] - p[0][2]) * (p[2][0] - p[0][0]) - (p[1][0] - p[0][0]) * (p[2][2] - p[0][2])
      floor += abs(ny) / 2
      if (ny > 0) up += ny / 2
    }
    assertTrue("$up of $floor m2 of floor face up", floor > 9 && up > floor * 0.97)
  }

  @Test
  fun staysWithinTheTriangleLimit() {
    assertTrue(scan().mesh(3_000).triangles in 500..3_000)
  }

  @Test
  fun anEmptyScanIsEmpty() {
    assertEquals(0, DepthVolume().mesh(1000).triangles)
  }

  @Test
  fun reportsNewPlacesOnce() {
    val volume = DepthVolume()
    val frame = look(floatArrayOf(0f, 1.4f, 1.5f), 0f, 0.6f, Random(1))
    assertTrue(volume.integrate(frame).size > 3000)
    assertEquals(0, volume.integrate(frame).size)
  }
}
