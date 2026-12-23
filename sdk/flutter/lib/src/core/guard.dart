import 'dart:async';

import 'package:flutter/foundation.dart';

/// Debug output with the prefix `[ouo]`. Silent unless `debug`, and never throws.
class DebugLog {
  const DebugLog(this.enabled);
  final bool enabled;

  void call(String message, [Object? detail]) {
    if (!enabled) return;
    try {
      debugPrint(detail == null ? '[ouo] $message' : '[ouo] $message: $detail');
    } catch (_) {
      // A broken debugPrint is the app's; a diagnostic is not worth an error.
    }
  }
}

/// The one place SDK errors end (ADR-0032 decision 10). Every entry point, timer and callback runs
/// inside [run]: what it throws is counted, and past [threshold] the SDK turns itself off.
class Guard {
  Guard({this.threshold = 20, this.log = const DebugLog(false)});
  final int threshold;
  final DebugLog log;

  /// Runs once, before [disabled] becomes true, so the teardown can still use guarded code.
  void Function()? onDisable;

  int errors = 0;
  bool disabled = false;
  bool _reporting = false;

  T? run<T>(String seam, T Function() fn, [T? fallback]) {
    if (disabled) return fallback;
    try {
      return fn();
    } catch (e) {
      report(seam, e);
      return fallback;
    }
  }

  /// The asynchronous form: the future never fails.
  Future<void> runAsync(String seam, Future<void> Function() fn) async {
    if (disabled) return;
    try {
      await fn();
    } catch (e) {
      report(seam, e);
    }
  }

  /// A callback the app gave us. Its errors are the app's: logged, not counted.
  T? host<T>(String seam, T Function() fn, [T? fallback]) {
    try {
      return fn();
    } catch (e) {
      log('app callback $seam threw', e.runtimeType);
      return fallback;
    }
  }

  void report(String seam, Object error) {
    errors++;
    log('internal error in $seam', error);
    if (disabled || _reporting || errors < threshold) return;
    _reporting = true;
    try {
      onDisable?.call();
    } catch (_) {
      // The teardown failed: the SDK is off all the same.
    }
    disabled = true;
    log('turned off after $errors internal errors');
  }
}
