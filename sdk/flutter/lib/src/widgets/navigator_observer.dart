import 'package:flutter/widgets.dart';

import '../ouo.dart';

/// Reports the screen each time the route on top changes. Give one to every `Navigator` (and to
/// go_router's `observers`, on the router and on each `ShellRoute`):
///
/// ```dart
/// MaterialApp(navigatorObservers: [OuoNavigatorObserver()])
/// GoRouter(observers: [OuoNavigatorObserver()], ...)
/// ```
///
/// Only full pages count: a dialog or a menu leaves the screen as it is.
class OuoNavigatorObserver extends NavigatorObserver {
  OuoNavigatorObserver({this.nameOf});

  /// The name of a route; default its `settings.name`. Use the pattern, not the values:
  /// `/product/:id`. A route without a name is not reported.
  final String? Function(Route<dynamic> route)? nameOf;

  @override
  void didChangeTop(Route<dynamic> topRoute, Route<dynamic>? previousTopRoute) {
    if (topRoute is! PageRoute) return;
    try {
      final name = nameOf == null ? topRoute.settings.name : nameOf!(topRoute);
      if (name != null && name.isNotEmpty) Ouo.trackNavigation(name);
    } catch (_) {
      // The app's callback threw: this route has no name.
    }
  }
}
