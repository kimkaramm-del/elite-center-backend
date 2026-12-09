import 'package:firebase_messaging/firebase_messaging.dart';
import 'package:flutter_test/flutter_test.dart';

import 'package:elite_center/data/notification_permission.dart';

void main() {
  test('recognizes existing notification permission grants', () {
    expect(
      NotificationPermission.isAuthorized(AuthorizationStatus.authorized),
      isTrue,
    );
    expect(
      NotificationPermission.isAuthorized(AuthorizationStatus.provisional),
      isTrue,
    );
    expect(
      NotificationPermission.isAuthorized(AuthorizationStatus.denied),
      isFalse,
    );
    expect(
      NotificationPermission.isAuthorized(AuthorizationStatus.notDetermined),
      isFalse,
    );
  });
}
