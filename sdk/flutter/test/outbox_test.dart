import 'dart:io';
import 'dart:typed_data';

import 'package:flutter_test/flutter_test.dart';
import 'package:ouo11y_flutter/src/core/drops.dart';
import 'package:ouo11y_flutter/src/core/guard.dart';
import 'package:ouo11y_flutter/src/core/outbox.dart';

import 'support.dart';

void main() {
  late Directory dir;
  late FakeClock clock;
  late Drops drops;
  late List<int> sent;
  late List<SendResult> answers;
  setUp(() {
    dir = Directory.systemTemp.createTempSync('ouo');
    clock = FakeClock();
    drops = Drops(clock, Guard());
    sent = [];
    answers = [];
  });
  tearDown(() => dir.deleteSync(recursive: true));

  SendResult answer(int status, {int? after, int rejected = 0}) => (status: status, retryAfterMs: after, rejected: rejected);
  Outbox make({int maxBytes = 1 << 20, int maxEntries = 500, bool held = false, Directory? at}) => Outbox(
    directory: Future.value(at ?? dir),
    send: (_, body) async {
      sent.add(body.first);
      return answers.isEmpty ? answer(200) : answers.removeAt(0);
    },
    drops: drops,
    guard: Guard(),
    clock: clock,
    maxBytes: maxBytes,
    maxEntries: maxEntries,
    held: held,
    random: () => 1,
  );
  Uint8List body(int tag, [int size = 10]) => Uint8List(size)..[0] = tag;
  Future<void> put(Outbox o, int tag, {bool keep = false, int size = 10}) => o.put(Signal.log, body(tag, size), records: 1, keep: keep);
  Future<void> settle() => Future<void>.delayed(const Duration(milliseconds: 200));
  int files() => dir.listSync().length;

  test('sent in order, then gone from disk', () async {
    final o = make();
    for (var i = 1; i <= 3; i++) {
      await put(o, i);
    }
    await o.drain();
    await settle();
    expect(sent, [1, 2, 3]);
    expect(files(), 0);
  });

  test('a refusal is dropped once, a later step is sent in the same run', () async {
    answers = [answer(500), answer(200)];
    final o = make();
    await put(o, 1);
    await put(o, 2);
    await o.drain();
    expect(sent, [1, 2]);
    expect(drops.totals[('log', 'rejected_status')], 1);
  });

  test('retried with a doubling wait; Retry-After wins; at most 5 minutes', () async {
    answers = [answer(503), answer(0), answer(429, after: 7000), answer(503, after: 9999999)];
    final o = make();
    await put(o, 1);
    await o.drain();
    Future<void> next(int seconds, int count) async {
      clock.advance(Duration(milliseconds: seconds * 1000 - 1));
      await settle();
      expect(sent, hasLength(count));
      clock.advance(const Duration(milliseconds: 1));
      await settle();
      expect(sent, hasLength(count + 1));
    }

    await next(1, 1);
    await next(2, 2);
    await next(7, 3);
    await next(300, 4);
    expect(o.length, 0);
  });

  test('a kill loses nothing: the next run sends it first', () async {
    answers = [answer(0)];
    final a = make();
    await put(a, 1);
    await put(a, 2);
    await a.drain();
    a.stop();
    final b = make();
    await put(b, 3);
    await b.drain();
    expect(sent, [1, 1, 2, 3]);
  });

  test('bounds: the oldest goes, errors last', () async {
    answers = List.filled(50, answer(0), growable: true);
    final o = make(maxEntries: 3);
    await put(o, 1, keep: true);
    await o.drain();
    for (var i = 2; i <= 6; i++) {
      await put(o, i);
    }
    await settle();
    expect(o.length, 3);
    expect(drops.totals[('log', 'outbox_evicted')], 3);
    expect(files(), 3);
    answers.clear();
    sent.clear();
    await o.drain();
    expect(sent, [1, 5, 6]);

    final small = make(maxBytes: 250);
    answers = [answer(0)];
    for (var i = 1; i <= 4; i++) {
      await put(small, i, size: 100);
    }
    expect(small.length, 2);
  });

  test('foreign, broken and half-written files', () async {
    File('${dir.path}/notes.txt').writeAsStringSync('x');
    File('${dir.path}/000000000001_log_1_0.gz.tmp').writeAsStringSync('half');
    File('${dir.path}/000000000002_log_x_0.gz').writeAsStringSync('?');
    File('${dir.path}/000000000003_log_1_0.gz').writeAsBytesSync([9]);
    final o = make();
    await o.drain();
    expect(sent, [9]);
    await put(o, 4);
    await o.drain();
    expect(sent, [9, 4]);
    expect(File('${dir.path}/notes.txt').existsSync(), isTrue);
    expect(File('${dir.path}/000000000001_log_1_0.gz.tmp').existsSync(), isFalse);
  });

  test('a file that vanished is counted, not stuck', () async {
    answers = [answer(0)];
    final o = make();
    await put(o, 1);
    await o.drain();
    for (final f in dir.listSync()) {
      f.deleteSync();
    }
    await o.drain();
    expect(o.length, 0);
    expect(drops.totals[('log', 'outbox_evicted')], 1);
  });

  test('disk full: sent from memory, and counted', () async {
    final o = make(at: Directory('/dev/null/nope'));
    await put(o, 1);
    await o.drain();
    expect(sent, [1]);
    expect(drops.totals[('log', 'persistence_failed')], 1);
  });

  test('held: nothing written or sent until released; cleared leaves nothing', () async {
    final o = make(held: true);
    await put(o, 1);
    await o.drain();
    expect(sent, isEmpty);
    expect(files(), 0);
    await o.release();
    expect(files(), 1);
    await o.drain();
    expect(sent, [1]);
    o.hold();
    await put(o, 2);
    await o.clear();
    await o.release();
    await o.drain();
    expect(sent, [1]);
    expect(files(), 0);
  });

  test('part refused by the Collector is counted', () async {
    answers = [answer(200, rejected: 4)];
    final o = make();
    await put(o, 1);
    await o.drain();
    expect(drops.totals[('log', 'partial_rejected')], 4);
  });
}
