import 'package:flutter/foundation.dart' show internal;
import 'package:flutter/widgets.dart';

import '../ouo.dart';
import 'pages.dart';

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

  /// The page on top of this navigator, a dialog over it or not.
  @internal
  PageRoute<dynamic>? page;

  @override
  void didPush(Route<dynamic> route, Route<dynamic>? previousRoute) => Pages.add(route, this);

  @override
  void didReplace({Route<dynamic>? newRoute, Route<dynamic>? oldRoute}) => Pages.add(newRoute, this);

  @override
  void didChangeTop(Route<dynamic> topRoute, Route<dynamic>? previousTopRoute) {
    // Given to a navigator that had pages already, it was not told of them.
    Pages.add(previousTopRoute, this);
    Pages.add(topRoute, this);
    if (topRoute is! PageRoute) return;
    page = topRoute;
    // Back on a page with a navigator of its own: that one reports nothing, its page is the same.
    if (Pages.nameInside(topRoute) ?? pageName(topRoute) case final name?) Ouo.trackNavigation(name);
  }

  @internal
  String? pageName(PageRoute<dynamic> route) {
    try {
      final name = nameOf == null ? route.settings.name : nameOf!(route);
      return name == null || name.isEmpty ? null : name;
    } catch (_) {
      // The app's callback threw: this route has no name.
      return null;
    }
  }
}
