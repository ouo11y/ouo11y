import 'package:flutter/services.dart';

import 'guard.dart';

/// The native half, over one channel (`doc/native-contract.md`). A call never fails: a missing
/// plugin, an old build or an error in native code is a null answer.
class NativeBridge {
  NativeBridge(this._log);
  final DebugLog _log;
  static const _channel = MethodChannel('dev.ouo/flutter');

  Future<T?> call<T>(String method, [Object? arguments]) async {
    try {
      final answer = await _channel.invokeMethod<Object?>(method, arguments);
      return answer is T ? answer : null;
    } catch (e) {
      _log('native $method failed', e is MissingPluginException ? 'no plugin' : e);
      return null;
    }
  }

  void listen(Future<void> Function(MethodCall call)? handler) => _channel.setMethodCallHandler(handler);
}
