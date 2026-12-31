package expo.modules.arscan

import android.content.Intent
import expo.modules.kotlin.Promise
import expo.modules.kotlin.exception.CodedException
import expo.modules.kotlin.exception.Exceptions
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

private const val REQUEST = 7301

class ArScanModule : Module() {
  private var pending: Promise? = null

  override fun definition() = ModuleDefinition {
    Name("ArScan")

    AsyncFunction("scan") { promise: Promise ->
      val activity = appContext.currentActivity ?: throw Exceptions.MissingActivity()
      pending?.resolve(null)
      pending = promise
      ScanResult.clear()
      activity.startActivityForResult(Intent(activity, ScanActivity::class.java), REQUEST)
    }

    OnActivityResult { _, payload ->
      if (payload.requestCode != REQUEST) return@OnActivityResult
      val promise = pending ?: return@OnActivityResult
      pending = null
      val error = ScanResult.error
      if (error != null) promise.reject(CodedException("ERR_SCAN", error, null)) else promise.resolve(ScanResult.json)
      ScanResult.clear()
    }
  }
}

/** A mesh is too large to travel in an Intent. Both sides live in the same process. */
internal object ScanResult {
  @Volatile var json: String? = null
  @Volatile var error: String? = null

  fun clear() {
    json = null
    error = null
  }
}
