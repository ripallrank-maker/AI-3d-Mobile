package expo.modules.arscan

import kotlin.math.abs
import kotlin.math.floor
import kotlin.math.min
import kotlin.math.sqrt

/** One depth picture. Depth in millimetres (0 = unknown), confidence 0..255, colour 0xRRGGBB, row by row from the top. */
class DepthFrame(
  val width: Int,
  val height: Int,
  val depth: ShortArray,
  val confidence: ByteArray,
  val color: IntArray,
  val fx: Float,
  val fy: Float,
  val cx: Float,
  val cy: Float,
  /** Camera to world, column-major. The camera looks along -Z with +Y up. */
  val pose: FloatArray,
)

/** Positions in metres, colours as r, g, b bytes. */
class ScanMesh(val positions: FloatArray, val colors: ByteArray, val indices: IntArray) {
  val triangles get() = indices.size / 3
}

/**
 * Averages many noisy depth pictures into one surface (a truncated signed distance field in sparse blocks),
 * then turns it into triangles with surface nets. No Android in here, so that it can be tested on its own.
 */
class DepthVolume(private val voxel: Float = 0.03f, private val maxBlocks: Int = 6000) {
  private class Block(val x: Int, val y: Int, val z: Int) {
    val distance = FloatArray(CELLS)
    val weight = FloatArray(CELLS)
    val color = FloatArray(CELLS * 3)
    val seen = BooleanArray(CELLS)
    var touched = 0
  }

  private val blocks = HashMap<Long, Block>()
  private val truncation = voxel * 3
  private var frames = 0

  /** True once there is no room for new areas. */
  val full get() = blocks.size >= maxBlocks

  /** Returns the points (x, y, z, ...) of places not covered by any earlier picture. */
  fun integrate(f: DepthFrame): FloatArray {
    frames++
    val m = f.pose
    val touched = ArrayList<Block>()
    val fresh = ArrayList<Float>()
    val blockSize = voxel * SIDE
    for (v in 0 until f.height) {
      for (u in 0 until f.width) {
        val d = usable(f, v * f.width + u)
        if (d == 0f) continue
        val dx = (u + 0.5f - f.cx) / f.fx
        val dy = (f.cy - v - 0.5f) / f.fy
        // From just in front of the surface to just behind it.
        var t = d - truncation
        while (true) {
          val x = m[0] * dx * t + m[4] * dy * t - m[8] * t + m[12]
          val y = m[1] * dx * t + m[5] * dy * t - m[9] * t + m[13]
          val z = m[2] * dx * t + m[6] * dy * t - m[10] * t + m[14]
          val block = blockAt(floor(x / blockSize).toInt(), floor(y / blockSize).toInt(), floor(z / blockSize).toInt())
          if (block != null && block.touched != frames) {
            block.touched = frames
            touched.add(block)
          }
          if (t >= d + truncation) break
          t = min(t + truncation, d + truncation)
        }
        val x = m[0] * dx * d + m[4] * dy * d - m[8] * d + m[12]
        val y = m[1] * dx * d + m[5] * dy * d - m[9] * d + m[13]
        val z = m[2] * dx * d + m[6] * dy * d - m[10] * d + m[14]
        val (ix, iy, iz) = Triple(floor(x / voxel).toInt(), floor(y / voxel).toInt(), floor(z / voxel).toInt())
        val home = blocks[key(ix shr BITS, iy shr BITS, iz shr BITS)] ?: continue
        val cell = cell(ix and MASK, iy and MASK, iz and MASK)
        if (!home.seen[cell]) {
          home.seen[cell] = true
          fresh.add(x); fresh.add(y); fresh.add(z)
        }
      }
    }
    for (b in touched) update(b, f)
    return fresh.toFloatArray()
  }

  private fun usable(f: DepthFrame, i: Int): Float {
    if ((f.confidence[i].toInt() and 0xff) < MIN_CONFIDENCE) return 0f
    val d = (f.depth[i].toInt() and 0xffff) / 1000f
    return if (d in NEAR..FAR) d else 0f
  }

  private fun blockAt(x: Int, y: Int, z: Int): Block? {
    val k = key(x, y, z)
    blocks[k]?.let { return it }
    if (full) return null
    return Block(x, y, z).also { blocks[k] = it }
  }

  private fun update(b: Block, f: DepthFrame) {
    val m = f.pose
    for (k in 0 until SIDE) for (j in 0 until SIDE) for (i in 0 until SIDE) {
      val wx = (b.x * SIDE + i) * voxel - m[12]
      val wy = (b.y * SIDE + j) * voxel - m[13]
      val wz = (b.z * SIDE + k) * voxel - m[14]
      val z = -(m[8] * wx + m[9] * wy + m[10] * wz)
      if (z < NEAR / 2) continue
      val u = floor((m[0] * wx + m[1] * wy + m[2] * wz) / z * f.fx + f.cx).toInt()
      val v = floor(f.cy - (m[4] * wx + m[5] * wy + m[6] * wz) / z * f.fy).toInt()
      if (u < 0 || v < 0 || u >= f.width || v >= f.height) continue
      val pixel = v * f.width + u
      val d = usable(f, pixel)
      if (d == 0f) continue
      val away = d - z
      if (away < -truncation) continue
      val c = cell(i, j, k)
      // Depth errors grow with distance, so close looks count for more.
      val w = (f.confidence[pixel].toInt() and 0xff) / 255f / (1f + d * d)
      val old = b.weight[c]
      val sum = old + w
      b.distance[c] = (b.distance[c] * old + min(1f, away / truncation) * w) / sum
      if (abs(away) < truncation || old == 0f) {
        val rgb = f.color[pixel]
        b.color[c * 3] = (b.color[c * 3] * old + (rgb shr 16 and 0xff) * w) / sum
        b.color[c * 3 + 1] = (b.color[c * 3 + 1] * old + (rgb shr 8 and 0xff) * w) / sum
        b.color[c * 3 + 2] = (b.color[c * 3 + 2] * old + (rgb and 0xff) * w) / sum
      }
      b.weight[c] = min(sum, MAX_WEIGHT)
    }
  }

  fun mesh(maxTriangles: Int): ScanMesh {
    val full = smooth(dropSpecks(surface()))
    var result = full
    var size = voxel
    while (result.triangles > maxTriangles) {
      size *= 1.2f
      result = cluster(full, size)
    }
    return result
  }

  /** One vertex per cell that the surface passes through, joined across every edge that it crosses. */
  private fun surface(): ScanMesh {
    val positions = Floats()
    val colors = Floats()
    val indices = Ints()
    val vertexOf = HashMap<Long, IntArray>()
    val n = SIDE + 1
    val dist = FloatArray(n * n * n)
    val known = BooleanArray(n * n * n)
    val rgb = FloatArray(n * n * n * 3)
    val corner = IntArray(8) { (it and 1) + (it shr 1 and 1) * n + (it shr 2) * n * n }

    for (b in blocks.values) {
      load(b, n, dist, known, rgb)
      val ids = IntArray(CELLS) { -1 }
      var any = false
      for (k in 0 until SIDE) for (j in 0 until SIDE) for (i in 0 until SIDE) {
        val at = i + j * n + k * n * n
        var inside = 0
        var complete = true
        for (c in corner) {
          if (!known[at + c]) complete = false
          if (dist[at + c] < 0) inside++
        }
        if (!complete || inside == 0 || inside == 8) continue
        var x = 0f; var y = 0f; var z = 0f
        var crossings = 0
        for (e in EDGES) {
          val (p, q) = e
          val dp = dist[at + corner[p]]
          val dq = dist[at + corner[q]]
          if ((dp < 0) == (dq < 0)) continue
          val t = dp / (dp - dq)
          x += (p and 1) + t * ((q and 1) - (p and 1))
          y += (p shr 1 and 1) + t * ((q shr 1 and 1) - (p shr 1 and 1))
          z += (p shr 2) + t * ((q shr 2) - (p shr 2))
          crossings++
        }
        ids[cell(i, j, k)] = positions.size / 3
        any = true
        positions.add((b.x * SIDE + i + x / crossings) * voxel)
        positions.add((b.y * SIDE + j + y / crossings) * voxel)
        positions.add((b.z * SIDE + k + z / crossings) * voxel)
        for (ch in 0 until 3) {
          var sum = 0f
          for (c in corner) sum += rgb[(at + c) * 3 + ch]
          colors.add(sum / 8)
        }
      }
      if (any) vertexOf[key(b.x, b.y, b.z)] = ids
    }

    fun vertex(x: Int, y: Int, z: Int) =
      vertexOf[key(x shr BITS, y shr BITS, z shr BITS)]?.get(cell(x and MASK, y and MASK, z and MASK)) ?: -1

    val q = IntArray(4)
    for (b in blocks.values) {
      load(b, n, dist, known, rgb)
      for (k in 0 until SIDE) for (j in 0 until SIDE) for (i in 0 until SIDE) {
        val at = i + j * n + k * n * n
        if (!known[at]) continue
        val here = dist[at] < 0
        val (x, y, z) = Triple(b.x * SIDE + i, b.y * SIDE + j, b.z * SIDE + k)
        for (axis in 0 until 3) {
          val next = at + STEP[axis][0] + STEP[axis][1] * n + STEP[axis][2] * n * n
          if (!known[next] || (dist[next] < 0) == here) continue
          val u = STEP[(axis + 1) % 3]
          val w = STEP[(axis + 2) % 3]
          q[0] = vertex(x - u[0] - w[0], y - u[1] - w[1], z - u[2] - w[2])
          q[1] = vertex(x - w[0], y - w[1], z - w[2])
          q[2] = vertex(x, y, z)
          q[3] = vertex(x - u[0], y - u[1], z - u[2])
          if (q.any { it < 0 }) continue
          // Faces look out of the solid, towards where the camera was.
          for (c in if (here) FRONT else BACK) indices.add(q[c])
        }
      }
    }
    return ScanMesh(positions.toArray(), colors.toBytes(), indices.toArray())
  }

  /** The block's values, plus the first layer of its neighbours. */
  private fun load(b: Block, n: Int, dist: FloatArray, known: BooleanArray, rgb: FloatArray) {
    known.fill(false)
    for (o in 0 until 8) {
      val (ox, oy, oz) = Triple(o and 1, o shr 1 and 1, o shr 2)
      val source = blocks[key(b.x + ox, b.y + oy, b.z + oz)] ?: continue
      for (k in if (oz == 0) 0 until SIDE else 0..0) for (j in if (oy == 0) 0 until SIDE else 0..0) for (i in if (ox == 0) 0 until SIDE else 0..0) {
        val from = cell(i, j, k)
        val to = i + ox * SIDE + (j + oy * SIDE) * n + (k + oz * SIDE) * n * n
        dist[to] = source.distance[from]
        known[to] = source.weight[from] >= MIN_WEIGHT
        for (ch in 0 until 3) rgb[to * 3 + ch] = source.color[from * 3 + ch]
      }
    }
  }

  /** Loose bits in the air are noise. */
  private fun dropSpecks(m: ScanMesh): ScanMesh {
    val parent = IntArray(m.positions.size / 3) { it }
    fun root(a: Int): Int {
      var r = a
      while (parent[r] != r) {
        parent[r] = parent[parent[r]]
        r = parent[r]
      }
      return r
    }
    for (i in m.indices.indices step 3) {
      parent[root(m.indices[i])] = root(m.indices[i + 1])
      parent[root(m.indices[i + 1])] = root(m.indices[i + 2])
    }
    val count = IntArray(parent.size)
    for (i in m.indices.indices step 3) count[root(m.indices[i])]++
    val least = min(150, (count.maxOrNull() ?: 0) / 4)
    val kept = Ints()
    for (i in m.indices.indices step 3) {
      if (count[root(m.indices[i])] >= least) for (c in 0 until 3) kept.add(m.indices[i + c])
    }
    return compact(m.positions, FloatArray(m.colors.size) { (m.colors[it].toInt() and 0xff).toFloat() }, kept.toArray())
  }

  /** Evens out what is left of the noise. Every other pass pushes back out, so that things do not shrink. */
  private fun smooth(m: ScanMesh): ScanMesh {
    var from = m.positions
    val count = from.size / 3
    for (strength in floatArrayOf(0.6f, -0.62f, 0.6f, -0.62f, 0.6f, -0.62f, 0.6f, -0.62f, 0.6f, -0.62f)) {
      val sum = FloatArray(from.size)
      val near = IntArray(count)
      for (i in m.indices.indices step 3) for (c in 0 until 3) {
        val a = m.indices[i + c]
        for (o in 1..2) {
          val b = m.indices[i + (c + o) % 3]
          near[a]++
          for (k in 0 until 3) sum[a * 3 + k] += from[b * 3 + k]
        }
      }
      from = FloatArray(from.size) { from[it] + strength * (sum[it] / near[it / 3] - from[it]) }
    }
    return ScanMesh(from, m.colors, m.indices)
  }

  /** Merges all vertices within each cube of the given size. */
  private fun cluster(m: ScanMesh, size: Float): ScanMesh {
    val ids = HashMap<Long, Int>()
    val count = m.positions.size / 3
    val home = IntArray(count) { i ->
      ids.getOrPut(key(floor(m.positions[i * 3] / size).toInt(), floor(m.positions[i * 3 + 1] / size).toInt(), floor(m.positions[i * 3 + 2] / size).toInt())) { ids.size }
    }
    val positions = FloatArray(ids.size * 3)
    val colors = FloatArray(ids.size * 3)
    val members = IntArray(ids.size)
    for (i in 0 until count) {
      members[home[i]]++
      for (c in 0 until 3) {
        positions[home[i] * 3 + c] += m.positions[i * 3 + c]
        colors[home[i] * 3 + c] += (m.colors[i * 3 + c].toInt() and 0xff).toFloat()
      }
    }
    for (i in positions.indices) {
      positions[i] /= members[i / 3]
      colors[i] /= members[i / 3]
    }
    val indices = Ints()
    for (i in m.indices.indices step 3) {
      val (a, b, c) = Triple(home[m.indices[i]], home[m.indices[i + 1]], home[m.indices[i + 2]])
      if (a == b || b == c || a == c) continue
      indices.add(a); indices.add(b); indices.add(c)
    }
    return compact(positions, colors, indices.toArray())
  }

  /** Drops vertices that no triangle uses. */
  private fun compact(positions: FloatArray, colors: FloatArray, indices: IntArray): ScanMesh {
    val moved = IntArray(positions.size / 3) { -1 }
    val p = Floats()
    val c = Floats()
    val out = IntArray(indices.size) { i ->
      val old = indices[i]
      if (moved[old] < 0) {
        moved[old] = p.size / 3
        for (k in 0 until 3) {
          p.add(positions[old * 3 + k])
          c.add(colors[old * 3 + k])
        }
      }
      moved[old]
    }
    return ScanMesh(p.toArray(), c.toBytes(), out)
  }

  private class Floats {
    private var data = FloatArray(1024)
    var size = 0
      private set

    fun add(v: Float) {
      if (size == data.size) data = data.copyOf(size * 2)
      data[size++] = v
    }

    fun toArray() = data.copyOf(size)
    fun toBytes() = ByteArray(size) { (data[it] + 0.5f).toInt().coerceIn(0, 255).toByte() }
  }

  private class Ints {
    private var data = IntArray(1024)
    private var size = 0

    fun add(v: Int) {
      if (size == data.size) data = data.copyOf(size * 2)
      data[size++] = v
    }

    fun toArray() = data.copyOf(size)
  }

  private companion object {
    const val BITS = 3
    const val SIDE = 1 shl BITS
    const val MASK = SIDE - 1
    const val CELLS = SIDE * SIDE * SIDE
    const val NEAR = 0.2f
    /** Phones without a depth sensor guess badly beyond this. */
    const val FAR = 4.5f
    const val MIN_CONFIDENCE = 90
    /** About two good looks from two metres. */
    const val MIN_WEIGHT = 0.25f
    const val MAX_WEIGHT = 20f
    val STEP = arrayOf(intArrayOf(1, 0, 0), intArrayOf(0, 1, 0), intArrayOf(0, 0, 1))
    val FRONT = intArrayOf(0, 1, 2, 0, 2, 3)
    val BACK = intArrayOf(0, 2, 1, 0, 3, 2)
    /** Pairs of cube corners that differ in one bit. */
    val EDGES = (0 until 8).flatMap { p -> listOf(1, 2, 4).filter { p and it == 0 }.map { intArrayOf(p, p or it) } }

    fun cell(i: Int, j: Int, k: Int) = i + j * SIDE + k * SIDE * SIDE
    fun key(x: Int, y: Int, z: Int) =
      ((x.toLong() and 0x1fffff) shl 42) or ((y.toLong() and 0x1fffff) shl 21) or (z.toLong() and 0x1fffff)
  }
}

/** Whether a camera pose shows something new: over 2 cm away, or turned by about 2 degrees. */
internal fun moved(a: FloatArray, b: FloatArray): Boolean {
  val (x, y, z) = Triple(a[12] - b[12], a[13] - b[13], a[14] - b[14])
  return sqrt(x * x + y * y + z * z) > 0.02f || a[8] * b[8] + a[9] * b[9] + a[10] * b[10] < 0.9995f
}
