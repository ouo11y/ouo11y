import 'package:flutter/widgets.dart';

import 'navigator_observer.dart';

/// Every page of every navigator that has an [OuoNavigatorObserver], also while it leaves the
/// screen. What the screen shows during a transition or a swipe is in the tree, not in the
/// navigator's idea of the page on top.
abstract final class Pages {
  static final _pages = <PageRoute<dynamic>, OuoNavigatorObserver>{};

  static void add(Route<dynamic>? route, OuoNavigatorObserver observer) {
    // A page that was popped stays until its transition is over.
    _pages.removeWhere((r, _) => !r.isActive && r.subtreeContext == null);
    if (route is PageRoute) _pages[route] = observer;
  }

  /// The elements of the pages whose name [test] holds for.
  static Set<Element> where(bool Function(String name) test) => {
    for (final MapEntry(key: page, value: observer) in _pages.entries)
      if (page.subtreeContext case final Element e)
        if (observer.pageName(page) case final name? when test(name)) e,
  };

  /// The name of the page to see inside [page]: that of the innermost navigator, when there is one.
  static String? nameInside(PageRoute<dynamic> page) {
    final outside = page.subtreeContext;
    if (outside == null) return null;
    String? found;
    var depth = -1;
    for (final MapEntry(key: inner, value: observer) in _pages.entries) {
      final e = inner.subtreeContext;
      if (identical(inner, page) || !identical(observer.page, inner) || e is! Element || e.depth <= depth) continue;
      var shown = false;
      e.visitAncestorElements((a) {
        final w = a.widget;
        // Another tab.
        if ((w is Offstage && w.offstage) || (w is Visibility && !w.visible)) return false;
        shown = identical(a, outside);
        return !shown;
      });
      if (!shown) continue;
      if (observer.pageName(inner) case final name?) {
        found = name;
        depth = e.depth;
      }
    }
    return found;
  }
}
