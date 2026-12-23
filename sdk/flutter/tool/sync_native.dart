// Copies the native sources the plugin compiles from sdk/ios and sdk/android into this package: a
// pub package cannot reach outside itself. sdk/ios and sdk/android stay the source of truth, the
// copies are gitignored and published (.pubignore).
//
//   dart tool/sync_native.dart          refresh the copies
//   dart tool/sync_native.dart --check  exit 1 when a copy is missing, extra or different
//
// The Swift targets become one module (CocoaPods builds one pod per plugin), so the imports
// between them go away; the C targets become the SwiftPM target `ouo11y_flutter_native`.
import 'dart:convert';
import 'dart:io';

const _swiftVendor = 'ios/ouo11y_flutter/Sources/ouo11y_flutter/Vendor';
const _cVendor = 'ios/ouo11y_flutter/Sources/ouo11y_flutter_native';
const _kotlinVendor = 'android/vendor';

/// Folders that hold copies only: anything else in them is stale.
const _owned = [_swiftVendor, _cVendor, _kotlinVendor];

const _swiftModules = {'OuoReplayCore', 'OuoVitals', 'OuoCrash'};
const _cModules = {'OuoCrashCore', 'OuoVitalsCore'};

/// Only what a stream of finished pictures needs: no view tree, masking plan, video or legacy upload.
/// (ChunkSpool and ChunkUploader hold the default folder and the transport; CapturePacer holds `ReplayMode`.)
const _replayCoreSwift = [
  'CapturePacer.swift',
  'ChunkSpool.swift',
  'ChunkUploader.swift',
  'Clock.swift',
  'DiskQueue.swift',
  'FrameComposer.swift',
  'Gzip.swift',
  'Models.swift',
  'TileDiffer.swift',
  'OTLP/PixelFormat.swift',
  'OTLP/Protobuf.swift',
  'OTLP/ReplayDelivery.swift',
  'OTLP/ReplayEnvelope.swift',
  'OTLP/ReplayFormat.swift',
  'OTLP/ReplayOptions.swift',
  'OTLP/ReplayStream.swift',
];

const _replayCoreKotlin = [
  'CapturePacer.kt',
  'DiskQueue.kt',
  'Logger.kt',
  'Models.kt',
  'Proto.kt',
  'ReplayDelivery.kt',
  'ReplayFormat.kt',
  'ReplayOptions.kt',
  'ReplayStream.kt',
  'TileDiffer.kt',
  'Transport.kt',
];

void main(List<String> args) {
  final package = File.fromUri(Platform.script).parent.parent;
  final sdk = package.parent;
  if (!Directory('${sdk.path}/ios/Sources').existsSync() || !Directory('${sdk.path}/android').existsSync()) {
    stderr.writeln('[ouo] sync_native: ${sdk.path} has no ios and android folder (run it in the ouo11y repository)');
    exit(1);
  }
  final wanted = _plan(sdk);
  if (args.contains('--check')) {
    final problems = _check(package, wanted);
    if (problems.isEmpty) {
      stdout.writeln('[ouo] sync_native: ${wanted.length} files up to date');
      return;
    }
    problems.forEach(stderr.writeln);
    stderr.writeln('[ouo] sync_native: run `dart tool/sync_native.dart` in sdk/flutter');
    exit(1);
  }
  final stale = _extra(package, wanted);
  for (final path in stale) {
    File('${package.path}/$path').deleteSync();
  }
  var written = 0;
  wanted.forEach((path, content) {
    final file = File('${package.path}/$path');
    // Unchanged files keep their time, so Xcode and Gradle do not rebuild them.
    if (file.existsSync() && file.readAsStringSync() == content) return;
    file.parent.createSync(recursive: true);
    file.writeAsStringSync(content);
    written++;
  });
  stdout.writeln('[ouo] sync_native: ${wanted.length} files, $written written, ${stale.length} removed');
}

/// Target path (relative to the package) to content.
Map<String, String> _plan(Directory sdk) {
  final out = <String, String>{};
  void add(String from, String to, [String Function(String) change = _same]) {
    out[to] = change(File('${sdk.path}/$from').readAsStringSync());
  }

  for (final f in _replayCoreSwift) {
    add('ios/Sources/OuoReplayCore/$f', '$_swiftVendor/OuoReplayCore/$f', _flattenSwift);
  }
  for (final module in ['OuoVitals', 'OuoCrash']) {
    for (final f in _list(sdk, 'ios/Sources/$module', '.swift')) {
      add('ios/Sources/$module/$f', '$_swiftVendor/$module/$f', _flattenSwift);
    }
  }
  for (final module in _cModules) {
    for (final f in _list(sdk, 'ios/Sources/$module', '.c')) {
      add('ios/Sources/$module/$f', '$_cVendor/$f');
    }
    for (final f in _list(sdk, 'ios/Sources/$module/include', '.h')) {
      add('ios/Sources/$module/include/$f', '$_cVendor/include/$f');
    }
  }
  add('ios/NOTICE', 'ios/NOTICE');
  add('ios/THIRD_PARTY_NOTICES', 'ios/THIRD_PARTY_NOTICES');

  for (final f in _replayCoreKotlin) {
    add('android/replay-core/src/main/kotlin/dev/ouo/replay/core/$f', '$_kotlinVendor/dev/ouo/replay/core/$f');
  }
  for (final module in ['signals-core', 'signals']) {
    for (final f in _list(sdk, 'android/$module/src/main/kotlin', '.kt')) {
      add('android/$module/src/main/kotlin/$f', '$_kotlinVendor/$f');
    }
  }
  add('android/NOTICE', '$_kotlinVendor/NOTICE');
  return out;
}

String _same(String s) => s;

final _import = RegExp(r'^import (\w+)$');

String _flattenSwift(String source) {
  final lines = <String>[];
  var native = false;
  for (final line in const LineSplitter().convert(source)) {
    final module = _import.firstMatch(line)?.group(1);
    if (_swiftModules.contains(module)) continue;
    if (_cModules.contains(module)) {
      if (!native) lines.addAll(['#if SWIFT_PACKAGE', 'import ouo11y_flutter_native', '#endif']);
      native = true;
      continue;
    }
    lines.add(line);
  }
  return '${lines.join('\n')}\n';
}

/// Files under [dir] with [extension], relative to it, sorted.
List<String> _list(Directory sdk, String dir, String extension) {
  final root = Directory('${sdk.path}/$dir');
  return [
    for (final e in root.listSync(recursive: true))
      if (e is File && e.path.endsWith(extension)) e.path.substring(root.path.length + 1),
  ]..sort();
}

List<String> _extra(Directory package, Map<String, String> wanted) => [
  for (final dir in _owned)
    if (Directory('${package.path}/$dir').existsSync())
      for (final e in Directory('${package.path}/$dir').listSync(recursive: true))
        if (e is File && !wanted.containsKey(e.path.substring(package.path.length + 1))) e.path.substring(package.path.length + 1),
];

List<String> _check(Directory package, Map<String, String> wanted) {
  final problems = <String>[];
  wanted.forEach((path, content) {
    final file = File('${package.path}/$path');
    if (!file.existsSync()) {
      problems.add('missing: $path');
    } else if (file.readAsStringSync() != content) {
      problems.add('differs: $path');
    }
  });
  return problems..addAll(_extra(package, wanted).map((p) => 'extra: $p'));
}
