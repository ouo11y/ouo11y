import 'package:flutter/widgets.dart';

import '../ouo.dart';

/// Goes around the whole app, once: `runApp(OuoRoot(child: MyApp()))`. Sees taps, and is what
/// replay takes its pictures of. Changes nothing the user sees.
class OuoRoot extends StatefulWidget {
  const OuoRoot({super.key, required this.child});
  final Widget child;

  @override
  State<OuoRoot> createState() => OuoRootState();
}

class OuoRootState extends State<OuoRoot> {
  static final _all = <OuoRootState>[];

  /// The one on screen; the last one wins when an app has two.
  static OuoRootState? get current => _all.lastOrNull;
  final boundary = GlobalKey(debugLabel: 'OuoRoot');

  @override
  void initState() {
    super.initState();
    _all.add(this);
  }

  @override
  void dispose() {
    _all.remove(this);
    super.dispose();
  }

  /// A finger that was down when this left the tree still ends here.
  void _pointer(PointerEvent event) => Ouo.engine?.pointer(event, mounted ? context as Element : null);

  @override
  Widget build(BuildContext context) => Listener(
    behavior: HitTestBehavior.translucent,
    onPointerDown: _pointer,
    onPointerMove: _pointer,
    onPointerUp: _pointer,
    onPointerCancel: _pointer,
    child: RepaintBoundary(key: boundary, child: widget.child),
  );
}

/// Names what it wraps on the timeline: a tap inside reads `Tap add-to-cart`.
class OuoTag extends StatelessWidget {
  const OuoTag(this.name, {super.key, required this.child});
  final String name;
  final Widget child;

  @override
  Widget build(BuildContext context) => child;
}

/// Always black in a replay, also inside [OuoUnmask]. Taps in it have no position.
class OuoMask extends StatelessWidget {
  const OuoMask({super.key, required this.child});
  final Widget child;

  @override
  Widget build(BuildContext context) => child;
}

/// Shown in a replay although the defaults would mask it. Passwords and [OuoMask] stay black.
class OuoUnmask extends StatelessWidget {
  const OuoUnmask({super.key, required this.child});
  final Widget child;

  @override
  Widget build(BuildContext context) => child;
}
