import 'package:flutter/widgets.dart';
import 'package:ouo11y_flutter/ouo11y_flutter.dart';

void startSdk(Map<String, Object?> launch) => Ouo.init(
  OuoConfig(
    endpoint: launch['endpoint']! as String,
    projectId: 'demo',
    projectToken: 'bench',
    service: const OuoService(name: 'bench', version: '1.0.0+1', environment: 'bench'),
    replay: OuoReplayOptions(enabled: launch['replay'] == true),
  ),
);
Widget wrap(Widget app) => OuoRoot(child: app);
List<NavigatorObserver> observers() => [OuoNavigatorObserver()];
