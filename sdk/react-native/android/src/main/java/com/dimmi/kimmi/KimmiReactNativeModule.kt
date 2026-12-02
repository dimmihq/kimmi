package com.dimmi.kimmi

import android.app.Activity
import android.content.Context
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.Rect
import android.os.Build
import android.os.Handler
import android.os.HandlerThread
import android.os.Looper
import android.text.InputType
import android.util.Base64
import android.view.PixelCopy
import android.view.SurfaceView
import android.view.TextureView
import android.view.View
import android.view.ViewGroup
import android.webkit.WebView
import android.widget.EditText
import android.widget.ImageView
import android.widget.TextView
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.bridge.ReadableMap
import java.io.ByteArrayOutputStream
import java.io.File
import java.security.SecureRandom
import java.util.Locale
import java.util.TimeZone
import kotlin.math.abs
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt

/**
 * The device half of @dimmi/kimmi-react-native: it takes a picture of the app's window, paints over
 * what must not be recorded, and hands the picture to JavaScript. It also keeps a few small values
 * and the batches that wait for the network.
 *
 * The rule for a frame: it is masked here, before it is encoded, or it is not sent. `capture`
 * answers null (no frame) whenever it cannot be sure the paint covers what it should.
 */
class KimmiReactNativeModule(private val context: ReactApplicationContext) : ReactContextBaseJavaModule(context) {
  private val main = Handler(Looper.getMainLooper())
  private val worker = HandlerThread("kimmi").apply { start() }
  private val work = Handler(worker.looper)
  private val values by lazy { context.getSharedPreferences("dev.kimmi.sdk", Context.MODE_PRIVATE) }
  private val queue by lazy { File(context.noBackupFilesDir, "kimmi-queue").apply { mkdirs() } }

  /** The hash of the frame sent last, so the same picture is not sent twice. Used on the worker only. */
  private var lastHash = 0L

  override fun getName() = "KimmiReactNative"

  override fun invalidate() {
    worker.quitSafely()
    super.invalidate()
  }

  // Device

  @ReactMethod
  fun info(promise: Promise) {
    val resources = context.resources
    val metrics = resources.displayMetrics
    val decor = context.currentActivity?.window?.decorView
    val width = if (decor != null && decor.width > 0) decor.width else metrics.widthPixels
    val height = if (decor != null && decor.height > 0) decor.height else metrics.heightPixels
    val packageInfo = runCatching { context.packageManager.getPackageInfo(context.packageName, 0) }.getOrNull()
    promise.resolve(Arguments.createMap().apply {
      putString("platform", "android")
      putString("model", Build.MODEL ?: "unknown")
      putString("osVersion", Build.VERSION.RELEASE ?: "0")
      putBoolean("tablet", resources.configuration.smallestScreenWidthDp >= 600)
      putString("appName", context.applicationInfo.loadLabel(context.packageManager).toString())
      putString("appVersion", packageInfo?.versionName ?: "0")
      putString("bundleId", context.packageName)
      putString("language", Locale.getDefault().toLanguageTag())
      putString("timezone", TimeZone.getDefault().id)
      putInt("width", (width / metrics.density).roundToInt())
      putInt("height", (height / metrics.density).roundToInt())
    })
  }

  // Frames

  @ReactMethod
  fun capture(options: ReadableMap, promise: Promise) {
    val rules = MaskRules(
      text = options.flag("maskAllText", false),
      inputs = options.flag("maskAllInputs", true),
      media = options.flag("blockMedia", false),
    )
    val scale = min(1.0, max(0.1, if (options.hasKey("scale")) options.getDouble("scale") else 1.0))
    val quality = min(1.0, max(0.1, if (options.hasKey("quality")) options.getDouble("quality") else 0.3))
    val force = options.flag("force", false)

    // The picture is taken with PixelCopy of a window, which Android has from 8 (API 26). Below it, no frames.
    if (Build.VERSION.SDK_INT < 26) {
      promise.resolve(null)
      return
    }
    main.post {
      try {
        val activity: Activity? = context.currentActivity
        val window = activity?.window
        val decor = window?.decorView
        if (activity == null || window == null || decor == null || !activity.hasWindowFocus() || decor.width <= 0 || decor.height <= 0) {
          promise.resolve(null)
          return@post
        }
        // A layout that is still being worked out says nothing sure about where its views are.
        if (decor.isLayoutRequested || decor.isInLayout) {
          promise.resolve(null)
          return@post
        }
        val before = MaskFinder(decor, rules).find()
        val density = context.resources.displayMetrics.density
        // One pixel per dp at scale 1, as a frame on iOS is one pixel per point.
        val ratio = (scale / density).toFloat()
        val bitmap = Bitmap.createBitmap(
          max(1, (decor.width * ratio).roundToInt()),
          max(1, (decor.height * ratio).roundToInt()),
          Bitmap.Config.ARGB_8888,
        )
        PixelCopy.request(window, bitmap, { result ->
          // Back on the main thread: the views are read again, where they are now.
          main.post {
            try {
              val after = MaskFinder(decor, rules).find()
              if (result != PixelCopy.SUCCESS || !same(before, after)) {
                bitmap.recycle()
                promise.resolve(null)
                return@post
              }
              val paint = Paint().apply { color = Color.rgb(33, 33, 33) }
              val canvas = Canvas(bitmap)
              for (rect in before) {
                canvas.drawRect(rect.left * ratio - 1, rect.top * ratio - 1, rect.right * ratio + 1, rect.bottom * ratio + 1, paint)
              }
              val widthDp = (decor.width / density).roundToInt()
              val heightDp = (decor.height / density).roundToInt()
              work.post { encode(bitmap, quality, force, widthDp, heightDp, promise) }
            } catch (error: Throwable) {
              bitmap.recycle()
              promise.resolve(null)
            }
          }
        }, work)
      } catch (error: Throwable) {
        // A frame that could not be masked for sure is a frame not sent.
        promise.resolve(null)
      }
    }
  }

  private fun encode(bitmap: Bitmap, quality: Double, force: Boolean, width: Int, height: Int, promise: Promise) {
    try {
      val out = ByteArrayOutputStream()
      val format = if (Build.VERSION.SDK_INT >= 30) Bitmap.CompressFormat.WEBP_LOSSY else @Suppress("DEPRECATION") Bitmap.CompressFormat.WEBP
      bitmap.compress(format, (quality * 100).roundToInt(), out)
      bitmap.recycle()
      val bytes = out.toByteArray()
      var hash = -3750763034362895579L
      for (byte in bytes) hash = (hash xor (byte.toLong() and 0xff)) * 1099511628211L
      if (hash == lastHash && !force) {
        promise.resolve("unchanged")
        return
      }
      lastHash = hash
      promise.resolve(Arguments.createMap().apply {
        putString("data", Base64.encodeToString(bytes, Base64.NO_WRAP))
        putInt("w", width)
        putInt("h", height)
        putString("format", "webp")
      })
    } catch (error: Throwable) {
      promise.resolve(null)
    }
  }

  private fun same(a: List<Rect>, b: List<Rect>): Boolean {
    if (a.size != b.size) return false
    for (i in a.indices) {
      val one = a[i]
      val other = b[i]
      if (abs(one.left - other.left) > 1 || abs(one.top - other.top) > 1 || abs(one.right - other.right) > 1 || abs(one.bottom - other.bottom) > 1) return false
    }
    return true
  }

  private fun ReadableMap.flag(key: String, fallback: Boolean) = if (hasKey(key) && !isNull(key)) getBoolean(key) else fallback

  // Small values

  @ReactMethod
  fun getItem(key: String, promise: Promise) {
    promise.resolve(values.getString(key, null))
  }

  @ReactMethod
  fun setItem(key: String, value: String?, promise: Promise) {
    values.edit().apply { if (value == null) remove(key) else putString(key, value) }.apply()
    promise.resolve(null)
  }

  // Random bytes

  /** Bytes from the system's secure random source, base64: session and visitor ids are made of them. */
  @ReactMethod
  fun random(count: Double, promise: Promise) {
    val bytes = ByteArray(min(4096, max(16, count.toInt())))
    SecureRandom().nextBytes(bytes)
    promise.resolve(Base64.encodeToString(bytes, Base64.NO_WRAP))
  }

  // Batches that wait for the network

  /** A batch's file, or null for a name that is not one of ours (it must not reach outside the folder). */
  private fun file(name: String): File? {
    if (name.isEmpty() || name.length > 80 || name.startsWith(".") || !name.all { it in 'a'..'z' || it in '0'..'9' || it == '-' || it == '.' }) return null
    return File(queue, name)
  }

  @ReactMethod
  fun queueWrite(name: String, base64: String, promise: Promise) {
    work.post {
      try {
        val target = file(name) ?: throw IllegalArgumentException("not a batch")
        val partial = File(queue, ".$name.part")
        partial.writeBytes(Base64.decode(base64, Base64.DEFAULT))
        if (!partial.renameTo(target)) throw IllegalStateException("could not save the batch")
        promise.resolve(null)
      } catch (error: Throwable) {
        promise.reject("kimmi_queue", error.message, error)
      }
    }
  }

  @ReactMethod
  fun queueRead(name: String, promise: Promise) {
    work.post {
      val target = file(name)
      promise.resolve(if (target != null && target.isFile) runCatching { Base64.encodeToString(target.readBytes(), Base64.NO_WRAP) }.getOrNull() else null)
    }
  }

  @ReactMethod
  fun queueRemove(name: String, promise: Promise) {
    work.post {
      file(name)?.delete()
      promise.resolve(null)
    }
  }

  @ReactMethod
  fun queueList(promise: Promise) {
    work.post {
      val list = Arguments.createArray()
      for (entry in queue.listFiles().orEmpty()) {
        if (!entry.isFile || entry.name.startsWith(".")) continue
        list.pushMap(Arguments.createMap().apply {
          putString("name", entry.name)
          putDouble("size", entry.length().toDouble())
        })
      }
      promise.resolve(list)
    }
  }
}

/** What the project asks to be painted over. */
data class MaskRules(val text: Boolean, val inputs: Boolean, val media: Boolean)

/** Walks the window's views and lists, in the window's pixels, every rectangle to paint over. */
class MaskFinder(private val root: View, private val rules: MaskRules) {
  private val rects = ArrayList<Rect>()
  private val origin = IntArray(2).also { root.getLocationInWindow(it) }
  private val nativeId: Int = root.resources.getIdentifier("view_tag_native_id", "id", root.context.packageName)

  fun find(): List<Rect> {
    walk(root, masked = false, unmasked = false)
    return rects
  }

  private fun walk(view: View, masked: Boolean, unmasked: Boolean) {
    if (view.visibility != View.VISIBLE || view.alpha < 0.01f || view.width <= 0 || view.height <= 0) return
    val marker = if (nativeId != 0) view.getTag(nativeId) as? String else null
    val insideMask = masked || marker == "kimmi-mask"
    val insideUnmask = unmasked || marker == "kimmi-unmask"

    if (insideMask || sensitive(view, insideUnmask)) {
      val at = IntArray(2)
      view.getLocationInWindow(at)
      // The view as it is drawn: its own scale counts, and what lies outside the window does not.
      val rect = Rect(
        at[0] - origin[0],
        at[1] - origin[1],
        at[0] - origin[0] + (view.width * view.scaleX).roundToInt(),
        at[1] - origin[1] + (view.height * view.scaleY).roundToInt(),
      )
      if (rect.intersect(0, 0, root.width, root.height)) rects.add(rect)
      // Everything inside is under the same paint.
      return
    }
    if (view is ViewGroup) {
      for (i in 0 until view.childCount) walk(view.getChildAt(i), insideMask, insideUnmask)
    }
  }

  private fun sensitive(view: View, unmasked: Boolean): Boolean {
    // What is typed. A password field is masked whatever the project says, and <Unmask> never shows an input.
    if (view is EditText) return password(view) || rules.inputs
    // Other apps' content, video and camera are never recorded.
    if (view is WebView || view is SurfaceView || view is TextureView) return true
    if (unmasked) return false
    if (rules.text && view is TextView) return true
    if (rules.media && view is ImageView) return true
    return false
  }

  private fun password(field: EditText): Boolean {
    val variation = field.inputType and InputType.TYPE_MASK_VARIATION
    return variation == InputType.TYPE_TEXT_VARIATION_PASSWORD ||
      variation == InputType.TYPE_TEXT_VARIATION_WEB_PASSWORD ||
      variation == InputType.TYPE_TEXT_VARIATION_VISIBLE_PASSWORD ||
      variation == InputType.TYPE_NUMBER_VARIATION_PASSWORD
  }
}
