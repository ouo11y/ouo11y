/// `dart:isolate` where there is none.
abstract class SendPort {}

class RawReceivePort {
  bool keepIsolateAlive = false;
  void Function(Object?)? handler;
  SendPort get sendPort => throw UnsupportedError('no isolates');
  void close() {}
}

class RemoteError extends Error {
  RemoteError(this.description, this.stackDescription);
  final String description;
  final String stackDescription;
}
